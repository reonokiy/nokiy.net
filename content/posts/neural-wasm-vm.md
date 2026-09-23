---
title: 用纯神经网络实现一个可微分的 WASM 虚拟机
date: 2026-03-18
duration: 25min
lang: zh
hidden: true
---

[[toc]]

一个问题：如果把 WASM 虚拟机里的每一个零件——指令寄存器、程序计数器、ALU、操作数栈、局部变量、控制流——全部拆掉，换成 `nn.Module`，能不能让它在 GPU 上跑起来？

我花了一些时间做了这个实验。最终得到了一个 7,560 参数、68 个子模块的 PyTorch 神经网络。它能执行包含循环、条件分支、算术运算在内的完整 WASM 字节码，全程在 GPU 上运行，并且整个执行流水线完全可微分——梯度可以从最终输出一路反向传播到初始输入。

这篇文章会一个组件一个组件地拆解这个虚拟机是怎么建的。

## 从一个想法开始

传统虚拟机的核心循环长这样：

```python
while not halted:
    instruction = program[ip]           # 整数索引
    opcode, operand = decode(instruction)
    if opcode == ADD:                   # Python 分支
        b, a = stack.pop(), stack.pop()
        stack.push(a + b)
    elif opcode == BR_IF:
        cond = stack.pop()
        if cond != 0:                   # 又一个分支
            ip += operand
        ...
    ip += 1
```

这里有两类对梯度不友好的操作：

1. **整数索引寻址**（`program[ip]`、`stack[sp]`）——不可微分，离散跳跃
2. **条件分支**（`if opcode == ADD`）——控制流取决于数据，梯度被切断

我的做法是把这两类操作全部替换成连续的张量运算。核心策略只有一句话：

> **让所有可能的操作并行执行，然后用 one-hot 向量加权选择正确的结果。**

这听起来像是巨大的浪费——为了执行一条 ADD 指令，你要同时跑 SUB、AND、OR、XOR、EQ、LT_S。但正是这种"浪费"消灭了所有 Python 分支，让整个 `forward()` 变成一条纯粹的张量计算流水线。没有 `if`，没有 `for`，GPU 可以完全并行。

## VM 的整体架构

先看全貌。整个虚拟机的状态是一组 float16 张量：

```python
class VMState(NamedTuple):
    ip: torch.Tensor        # (8,)    指令指针，8-bit 二进制
    sp: torch.Tensor        # (8,)    栈指针，8-bit 二进制
    stack: torch.Tensor     # (64, 8) 操作数栈，64 个 8-bit 槽位
    locals: torch.Tensor    # (16, 8) 局部变量，16 个 8-bit 槽位
    halted: torch.Tensor    # (1,)    停机标志
```

注意这里的"8-bit 二进制"不是指 `torch.int8`，而是 8 个 float16 值，每个要么是 `0.0` 要么是 `1.0`。整数 42 表示为 `[0, 1, 0, 1, 0, 1, 0, 0]`（LSB 在前）。这种表示让所有位运算都可以用简单的算术完成。

每次调用 `forward()`，VM 执行一个指令周期，分四个阶段：

```
① FETCH    →  从程序内存读取当前指令
② DECODE   →  拆分 opcode 和 operand，opcode 转为 one-hot
③ EXECUTE  →  所有 ALU 操作并行执行，读栈、读局部变量
④ WRITEBACK → 根据 opcode one-hot 路由，选择正确的状态更新
```

下面逐一拆解每个组件。

## 组件一：乘积精确匹配——神经内存总线

这是整个系统最基础的积木。传统 VM 用整数索引读内存（`program[ip]`），但在神经网络里没有整数索引这种东西。我需要一种方法，给定一个二进制地址向量，从一个矩阵里精确读出对应行。

### 问题的数学化

假设我有一个 query 地址 $Q \in \{0,1\}^n$ 和一组 key 地址 $K_i \in \{0,1\}^n$（$i = 0, 1, \ldots, N-1$）。我想要一个函数，当 $Q = K_i$ 时输出 1，否则输出 0。

直觉很简单：对每一位检查是否匹配，然后把所有位的匹配结果**乘起来**。只要有一位不匹配，乘积就是 0。

$$
\text{match}_{ij} = Q_j \cdot K_{ij} + (1 - Q_j)(1 - K_{ij})
$$

$$
\text{attention}_i = \prod_{j=0}^{n-1} \text{match}_{ij}
$$

当 $Q_j = K_{ij}$ 时，$\text{match}_{ij} = 1$；否则 $\text{match}_{ij} = 0$。乘积 $\prod_j$ 只有在所有位都匹配时才为 1。

### 实现

```python
def product_address(query: torch.Tensor, keys: torch.Tensor) -> torch.Tensor:
    # match: (num_entries, n_bits), 每个元素是 0 或 1
    match = query.unsqueeze(0) * keys + (1.0 - query.unsqueeze(0)) * (1.0 - keys)
    # 对所有位取乘积 → (num_entries,)
    return match.prod(dim=-1)
```

这个函数返回一个长度为 $N$ 的向量，恰好是 one-hot 的——对应地址那个位置是 1.0，其他全是 0.0。

**关键性质**：这不是近似。对于二进制输入，结果是数学上精确的 one-hot。同时，因为所有操作（乘法、加法、`prod`）都是可微分的，梯度可以正常回传。

不需要 softmax。不需要温度参数。不需要任何 trick。

### NeuralExactMatch 模块

把这个函数包装成一个通用的读写模块：

```python
class NeuralExactMatch(nn.Module):
    def __init__(self, num_entries: int, n_bits: int):
        super().__init__()
        # 预计算所有位置的 key 向量: keys[i] = int_to_bits(i)
        keys = torch.zeros(num_entries, n_bits, dtype=torch.float16)
        for i in range(num_entries):
            for b in range(n_bits):
                keys[i, b] = float((i >> b) & 1)
        self.register_buffer('keys', keys)

    def read(self, query, values):
        """values[address]"""
        attention = product_address(query, self.keys)  # one-hot
        return attention @ values                       # 矩阵乘法选出对应行

    def write(self, query, values, new_value):
        """values[address] = new_value"""
        mask = product_address(query, self.keys).unsqueeze(-1)
        return (1.0 - mask) * values + mask * new_value.unsqueeze(0)
```

`read` 通过 one-hot attention 做矩阵乘法，效果等价于 `values[index]`。`write` 通过掩码混合，等价于 `values[index] = new_value`。

这个模块被用于整个 VM 的所有内存访问：
- **取指**：`NeuralFetch` 用它读 `program[IP]`
- **栈操作**：`NeuralStack` 用它读写 `stack[SP]`
- **局部变量**：`NeuralLocals` 用它读写 `locals[idx]`

## 组件二：NeuralFetch——取指单元

取指是最简单的组件：给定当前 IP，从程序张量里读出对应指令。

```python
class NeuralFetch(nn.Module):
    def __init__(self, cfg: VMConfig):
        super().__init__()
        self.exact_match = NeuralExactMatch(cfg.max_instructions, cfg.n_bits)

    def forward(self, ip, program):
        """program: (128, 12)，每行是一条指令 (4bit opcode + 8bit operand)"""
        return self.exact_match.read(ip, program)  # 返回 (12,) 指令向量
```

程序被编码为一个 `(128, 12)` 的张量，128 条指令槽，每条指令 12 位（4 位 opcode + 8 位 operand）。IP 是一个 8-bit 二进制向量，通过精确匹配从 128 行里选出当前指令。

## 组件三：NeuralDecode——解码单元

拿到指令后，需要拆分成 opcode 和 operand，并把 opcode 从 4-bit 二进制转成 16 维 one-hot 向量。

```python
class NeuralDecode(nn.Module):
    def __init__(self, cfg: VMConfig):
        super().__init__()
        self.opcode_to_onehot = NeuralBinaryToOneHot(cfg.opcode_bits)

    def forward(self, instruction):
        opcode_bits = instruction[:4]   # 前 4 位
        operand = instruction[4:]       # 后 8 位
        opcode_onehot = self.opcode_to_onehot(opcode_bits)  # (16,) one-hot
        return opcode_onehot, operand
```

`NeuralBinaryToOneHot` 的原理和精确匹配完全一样——预存 16 个可能的 4-bit 编码（`0000`, `0001`, ..., `1111`），用乘积匹配找到输入对应的那个。

```python
class NeuralBinaryToOneHot(nn.Module):
    def __init__(self, n_bits: int):
        super().__init__()
        num_values = 1 << n_bits  # 4 bits → 16 个值
        keys = torch.zeros(num_values, n_bits, dtype=torch.float16)
        for k in range(num_values):
            for j in range(n_bits):
                keys[k, j] = float((k >> j) & 1)
        self.register_buffer('keys', keys)

    def forward(self, x):
        return product_address(x, self.keys)  # (16,) one-hot
```

解码完成后，opcode one-hot 就是驱动整个 VM 路由的"控制信号"。比如如果当前指令是 `ADD`（opcode=1），那么 one-hot 向量的第 1 个位置是 1.0，其他全是 0.0。

## 组件四：NeuralALU——算术逻辑单元

ALU 是 VM 里最复杂的部分。它需要实现 7 种运算：ADD、SUB、AND、OR、XOR、EQ、LT_S。所有运算并行执行，由 opcode one-hot 选择最终结果。

### NeuralAdder：用 ReLU 做进位加法

这是最有趣的组件。一个 8-bit 二进制加法器，完全由两层全连接网络实现：

```python
class NeuralAdder(nn.Module):
    def __init__(self, n_bits: int):
        super().__init__()
        self.layer1 = nn.Linear(2 * n_bits, 4 * n_bits, dtype=torch.float16)
        self.relu = nn.ReLU()
        self.layer2 = nn.Linear(4 * n_bits, n_bits, dtype=torch.float16)
        # ... 手工构造权重 ...
```

结构是 `Linear(16→32) → ReLU → Linear(32→8)`。输入是两个 8-bit 数拼接成的 16 维向量，输出是 8-bit 和。

关键在于隐藏层的 32 个神经元是怎么工作的：

**前 16 个神经元**（直通）：直接透传输入的 $A_i$ 和 $B_i$，供输出层使用。

**后 16 个神经元**（进位检测）：每两个一组 $(H_1, H_2)$ 负责检测第 $i$ 位的进位。原理是：

- $H_1$ 的权重把 $A_0 + B_0 + A_1 + B_1 + \ldots + A_i + B_i$ 的加权和（按二进制位权）累加起来，阈值设为 $2^{i+1} - 1$
- $H_2$ 的阈值设为 $2^{i+1}$
- 经过 ReLU 后，$H_1 - H_2$ 就是一个阶跃函数——当低位之和 $\geq 2^{i+1}$ 时输出 1（有进位），否则输出 0

输出层把这些信号重组：

$$
S_i = A_i + B_i + C_{i-1} - 2 \cdot C_i
$$

其中 $C_i$ 是第 $i$ 位的进位。这就是标准全加器的公式。

**权重完全手工构造，注册时设为 frozen（不参与训练）。** 这不是在"训练"一个加法器，而是直接把加法器的电路逻辑编码进了网络权重里。结果是数学上精确的。

### 其他 ALU 操作

有了加法器，其他运算都可以在上面构建：

**减法器** `NeuralSubtractor`：用补码实现 $b - a = b + \text{NOT}(a) + 1$。先对 $a$ 按位取反（`1.0 - a`），加 1 得到 $-a$ 的补码，再和 $b$ 相加。内部串联了两个 `NeuralAdder`。

**位运算** 直接利用 `{0, 1}` 输入的算术性质：

```python
# NeuralBitwiseAnd: AND(a, b) = ReLU(a + b - 1)
# 0+0-1=-1 → ReLU → 0,  0+1-1=0 → 0,  1+0-1=0 → 0,  1+1-1=1 → 1 ✓

# NeuralBitwiseOr: OR(a, b) = (a + b) - AND(a, b)
# 两层网络：第一层算 sum 和 AND，第二层做差

# NeuralBitwiseXor: XOR(a, b) = (a + b) - 2·AND(a, b)
# 同样的两层结构，只是第二层系数不同
```

**相等判断** `NeuralEq`：先 XOR，再对所有位求和。如果和为 0 则相等。用 `ReLU(0.5 - sum) * 2` 实现阶跃检测。

**有符号小于** `NeuralLtS`：这是最复杂的 ALU 操作。需要处理符号位不同和相同两种情况：
- 符号位不同：负数一定小于正数，结果就是 $b$ 的符号位
- 符号位相同：计算 $b - a$，看差值的符号位
- 用神经 MUX 混合两条路径：`result = sign_diff * (1 - sign_xor) + sign_b * sign_xor`

### ALU 的调度

所有 7 个操作并行执行，然后用 opcode one-hot 做加权求和：

```python
class NeuralALU(nn.Module):
    def forward(self, opcode_onehot, a, b):
        results = {
            1: self.add(a, b),
            2: self.sub(a, b),
            3: self.bitwise_and(a, b),
            4: self.bitwise_or(a, b),
            5: self.bitwise_xor(a, b),
            6: self.eq(a, b),
            7: self.lt_s(a, b),
        }
        result = torch.zeros_like(a)
        for op_idx, op_result in results.items():
            result = result + opcode_onehot[op_idx] * op_result
        return result
```

因为 opcode one-hot 只有一个位置是 1，这就是一个精确的多路选择器。当指令是 `ADD` 时，`opcode_onehot[1] = 1.0`，其他全为 0，所以 `result = add_result`。

## 组件五：NeuralStack——神经操作数栈

栈的实现建立在 `NeuralExactMatch` 和 `NeuralAdder` 之上。SP（栈指针）指向下一个空槽位。

```python
class NeuralStack(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        self.exact_match = NeuralExactMatch(cfg.stack_depth, cfg.n_bits)
        self.adder = NeuralAdder(cfg.n_bits)
        # 常量
        self.register_buffer('one', int_to_bits(1))    # [1,0,0,0,0,0,0,0]
        self.register_buffer('neg_one', int_to_bits(-1))  # [1,1,1,1,1,1,1,1] (补码)
```

**peek（读栈顶）**：先算 `SP - 1`（用加法器加 `-1` 的补码），再用精确匹配读 `stack[SP-1]`：

```python
def peek(self, stack, sp):
    sp_minus_1 = self.adder(sp, self.neg_one)
    return self.exact_match.read(sp_minus_1, stack)
```

**push**：在 `stack[SP]` 位置写入值，然后 `SP += 1`：

```python
def push(self, stack, sp, value):
    new_stack = self.exact_match.write(sp, stack, value)
    new_sp = self.adder(sp, self.one)
    return new_stack, new_sp
```

**pop**：`SP -= 1`，读出 `stack[SP]`（不清除原位置，lazy deletion）：

```python
def pop(self, stack, sp):
    new_sp = self.adder(sp, self.neg_one)
    value = self.exact_match.read(new_sp, stack)
    return stack, new_sp, value
```

注意这里的每个栈操作都需要至少一次加法（调整 SP）和一次精确匹配（读写栈），所以单条指令的计算量不小。但重要的是**一切都是可微分的**——SP 的调整用的是 NeuralAdder，内存寻址用的是乘积匹配。

## 组件六：NeuralLocals——局部变量

这是最简单的组件，就是精确匹配的直接封装：

```python
class NeuralLocals(nn.Module):
    def __init__(self, cfg):
        super().__init__()
        self.exact_match = NeuralExactMatch(cfg.num_locals, cfg.n_bits)

    def get(self, idx, locals_mem):
        return self.exact_match.read(idx, locals_mem)

    def set(self, idx, locals_mem, value):
        return self.exact_match.write(idx, locals_mem, value)
```

16 个局部变量，每个 8-bit。operand 字段直接作为索引的二进制向量，通过精确匹配定位。

## 组件七：NeuralControlFlow——控制流

控制流需要处理四种情况：
1. **默认**：IP += 1（顺序执行）
2. **BR**（无条件跳转）：IP += operand
3. **BR_IF**（条件跳转）：如果条件非零则 IP += operand，否则 IP += 1
4. **HALT**：IP 不变，设置停机标志

这四条路径**全部并行计算**，最终用 opcode one-hot 选择：

```python
class NeuralControlFlow(nn.Module):
    def forward(self, ip, opcode_onehot, operand, cond_value, halted):
        # 四条路径并行
        ip_plus_1 = self.adder(ip, self.one)        # 默认
        ip_branch = self.adder(ip, operand)          # 跳转目标

        # 条件检测：cond_value 是否非零？
        cond_sum = cond_value.sum()
        cond_nonzero = torch.relu(cond_sum) - torch.relu(cond_sum - 1.0)
        # cond_sum=0 → 0.0, cond_sum≥1 → 1.0

        # BR_IF 的 IP：条件为真取跳转，为假取 IP+1
        ip_br_if = cond_nonzero * ip_branch + (1.0 - cond_nonzero) * ip_plus_1

        # 用 opcode one-hot 选择最终 IP
        is_br = opcode_onehot[Opcode.BR]
        is_br_if = opcode_onehot[Opcode.BR_IF]
        is_halt = opcode_onehot[Opcode.HALT]
        w_default = 1.0 - is_br - is_br_if - is_halt

        new_ip = (w_default * ip_plus_1
                  + is_br * ip_branch
                  + is_br_if * ip_br_if
                  + is_halt * ip)

        # 停机锁存：一旦设置就永不清除
        new_halted = torch.clamp(halted + opcode_onehot[Opcode.HALT], max=1.0)

        return new_ip, new_halted
```

条件检测那里值得多看一眼。`cond_value` 是一个 8-bit 二进制向量，需要判断它是否全零。做法是先求和（`sum`），然后用 `ReLU(x) - ReLU(x-1)` 构造一个可微分的"非零检测器"：输入为 0 时输出 0，输入 $\geq 1$ 时输出 1。这比 `(x > 0).float()` 好在它是连续的、可微的。

## 组件八：Writeback——状态更新路由

这是 `forward()` 里最复杂的部分。每条指令对栈的影响不同：

- **CONST / GET**：push 一个值 → SP+1
- **ALU ops**（ADD, SUB, ...）：pop 2, push 1 → SP-1
- **SET / BR_IF**：pop 1 → SP-1
- **BR / BLOCK / LOOP / END / HALT**：不影响栈

VM 先**并行计算每条路径的结果**，再用 opcode one-hot 混合：

```python
# 路径 A: push (CONST, GET)
push_value = is_const * operand + is_get * local_value
stack_after_push, sp_after_push = self.stack.push(stack, sp, push_value)

# 路径 B: ALU (pop 2 + push 1)
_, sp_pop2, _, _ = self.stack.pop2(stack, sp)
stack_after_alu, sp_after_alu = self.stack.push(stack, sp_pop2, alu_result)

# 路径 C: pop 1 (SET, BR_IF)
_, sp_pop1, popped_value = self.stack.pop(stack, sp)

# 路径 D: no-op (BR, BLOCK, LOOP, END, HALT)
# stack 和 sp 不变

# 选择最终 SP
new_sp = (is_push * sp_after_push
          + is_alu * sp_after_alu
          + is_pop1 * sp_pop1
          + is_noop * sp)

# 选择最终 stack
new_stack = (is_push * stack_after_push
             + is_alu * stack_after_alu
             + is_pop1 * stack
             + is_noop * stack)
```

局部变量只有 SET 指令会修改：

```python
new_locals_if_set = self.locals_unit.set(operand, locals_mem, popped_value)
new_locals = is_set * new_locals_if_set + (1.0 - is_set) * locals_mem
```

最后，如果 VM 已经 halted，用线性混合冻结所有状态：

```python
h = halted[0]
final_ip = h * ip + (1.0 - h) * new_ip
final_sp = h * sp + (1.0 - h) * new_sp
final_stack = h * stack + (1.0 - h) * new_stack
final_locals = h * locals_mem + (1.0 - h) * new_locals
```

这个停机锁存很巧妙：一旦 halted = 1，所有 `new_*` 的系数变成 0，状态完全冻结。这意味着你可以安全地多跑几个 cycle，结果不会变。`run()` 方法利用这一点直接跑固定步数，不需要逐步检查是否停机，全程留在 GPU 上：

```python
def run(self, program, max_steps=1000):
    state = self.initial_state()
    for _ in range(max_steps):
        state = self.forward(state, program)
    return state
```

## 指令集

16 个 opcode，覆盖 WASM 核心子集：

| Opcode | 助记符 | 语义 |
|--------|--------|------|
| 0 | `i32.const imm` | push 立即数 |
| 1 | `i32.add` | pop a, b; push a+b |
| 2 | `i32.sub` | pop a, b; push b-a |
| 3 | `i32.and` | pop a, b; push a&b |
| 4 | `i32.or` | pop a, b; push a\|b |
| 5 | `i32.xor` | pop a, b; push a^b |
| 6 | `i32.eq` | pop a, b; push (a==b) |
| 7 | `i32.lt_s` | pop a, b; push (b<a) signed |
| 8 | `local.get idx` | push locals[idx] |
| 9 | `local.set idx` | pop val; locals[idx]=val |
| 10 | `br offset` | IP += offset |
| 11 | `br_if offset` | pop cond; if cond≠0: IP+=offset |
| 12 | `block` | 结构标记（汇编器处理） |
| 13 | `loop` | 结构标记 |
| 14 | `end` | 结构标记 |
| 15 | `halt` | 设置停机锁存 |

## 汇编器和 WASM 加载器

为了方便使用，我写了两层前端。

### 文本汇编器

直接写类 WASM 的文本，支持注释：

```python
program = assemble_text("""
    i32.const 100
    i32.const 55
    i32.add       ; 100 + 55
    halt
""")
```

### Tuple 汇编器

更精确的控制，直接写 opcode-operand 对：

```python
program = assemble_tuples([
    (Opcode.CONST, 42),
    (Opcode.HALT, 0),
])
```

### WASM 二进制加载器

解析真正的 `.wasm` 文件，翻译成 VM 指令。支持 LEB128 编码、block/loop 结构、前向/后向跳转回填，以及复合指令展开（比如 `local.tee` 展开为 `local.set + local.get`，`i32.eqz` 展开为 `i32.const 0 + i32.eq`）。

甚至可以从 C 源码一路编译到 Neural VM：

```python
from neural_wasm.wasm_loader import compile_and_load

program, module = compile_and_load(
    c_source='int add(int a, int b) { return a + b; }',
    func_name='add',
    args=[3, 5],
)
vm = NeuralWasmVM()
state = vm.run(program)
assert vm.stack_top(state) == 8
```

内部调用 `clang --target=wasm32` 编译成 `.wasm`，然后解析字节码翻译成 VM 指令。

## 跑几个实际的例子

### 基本算术

```python
vm = NeuralWasmVM()

# 3 + 5 = 8
program = assemble_tuples([
    (Opcode.CONST, 3),
    (Opcode.CONST, 5),
    (Opcode.ADD, 0),
    (Opcode.HALT, 0),
])
state = vm.run(program)
assert vm.stack_top(state) == 8

# 10 - 3 = 7
program = assemble_tuples([
    (Opcode.CONST, 10),
    (Opcode.CONST, 3),
    (Opcode.SUB, 0),
    (Opcode.HALT, 0),
])
state = vm.run(program)
assert vm.stack_top(state) == 7
```

### 循环：计算 1+2+3+4+5

```python
vm = NeuralWasmVM()
program = assemble_tuples([
    (Opcode.CONST, 5),     # local[0] = 5 (计数器)
    (Opcode.SET, 0),
    (Opcode.CONST, 0),     # local[1] = 0 (累加器)
    (Opcode.SET, 1),
    # -- loop body (IP=4) --
    (Opcode.GET, 1),       # push 累加器
    (Opcode.GET, 0),       # push 计数器
    (Opcode.ADD, 0),       # 累加
    (Opcode.SET, 1),       # 存回
    (Opcode.GET, 0),       # push 计数器
    (Opcode.CONST, 1),
    (Opcode.SUB, 0),       # 计数器 - 1
    (Opcode.SET, 0),       # 存回
    (Opcode.GET, 0),       # push 计数器
    (Opcode.BR_IF, 247),   # if 计数器 ≠ 0: 跳回 IP=4
                            # 247 是 -9 的 8-bit 补码 (256-9)
    (Opcode.GET, 1),       # push 结果
    (Opcode.HALT, 0),
])
state = vm.run(program, max_steps=200)
assert vm.stack_top(state) == 15
```

这个循环跑了 5 轮，每轮 10 条指令，总共约 50 个 cycle。每个 cycle 都是一次 `forward()` 调用。

### GPU 上运行

```python
vm = NeuralWasmVM()
vm = vm.to('cuda')  # 整个 VM 搬到 GPU

program = assemble_tuples([
    (Opcode.CONST, 100),
    (Opcode.CONST, 55),
    (Opcode.ADD, 0),
    (Opcode.HALT, 0),
])
state = vm.run(program)
assert vm.stack_top(state) == 155  # 在 GPU 上计算，结果正确
```

## 作为 Transformer Expert Block

到目前为止这只是一个"能跑的玩具"。真正有趣的是把它嵌入到 Transformer 里。

### NeuralVMExpert

`NeuralVMExpert` 把 VM 包装成标准的 `(batch, seq_len, d_model) → (batch, seq_len, d_model)` 接口，可以直接替换 Transformer 里的 FFN：

```python
class NeuralVMExpert(nn.Module):
    def __init__(self, d_model, program_source, ...):
        # 编码器：d_model → 二进制局部变量
        self.encoder = nn.Linear(d_model, num_input_locals * n_bits)
        # ALU（冻结）
        self.alu = NeuralALU(cfg)
        # 解码器：二进制局部变量 → d_model
        self.decoder = nn.Linear(num_output_locals * n_bits, d_model)
        # 在 init 时编译程序为直接 ALU 调用序列
        self._compiled_ops = _compile_program(program, cfg)
```

数据流：

```
token embedding (float)
    │
    ▼
Encoder (Linear)  →  连续值
    │
STE Binarize      →  {0, 1} 二进制
    │
    ▼
locals[0..7] ← 二进制值
    │
编译后的 ALU 调用序列（无 fetch/decode 循环）
    │
    ▼
locals[0..7] → 修改后的二进制值
    │
Decoder (Linear)  →  float embedding
    │
scale + residual
    │
    ▼
output embedding
```

**Straight-Through Estimator (STE)**：编码器输出是连续值，需要二值化为 `{0, 1}` 才能喂给 ALU。前向用 `round(x)`（不可微），反向直接透传梯度。这是一个标准的 trick，在 BinaryConnect、量化训练等领域广泛使用。

**编译优化**：初始化时，程序被"编译"成一系列直接的 ALU 函数调用（跳过 fetch/decode/stack 开销）。运行时就是一串 `self.alu.add(a, b)` 调用，全部 batch 并行。

ALU 权重冻结，只有编码器和解码器参与训练。这意味着 VM 内部的计算是确定性的、可解释的，但输入输出的编码方式是学出来的。

### FastAdderExpert：极速版

在加法实验里，我做了一个更激进的简化版——`FastAdderExpert` 只保留一个 `NeuralAdder`，跳过整个 VM 架构：

```python
class FastAdderExpert(nn.Module):
    def forward(self, x):
        encoded = self.encoder(x)            # (N, 16)
        binary = ste_binarize(encoded)       # {0, 1}
        a = binary[:, :8]                    # 操作数 A
        b = binary[:, 8:]                    # 操作数 B
        c = self.adder(a, b)                 # 精确加法
        decoded = self.decoder(cat([a,b,c])) # 连同输入一起解码
        return self.scale * decoded + x      # 残差连接
```

这等价于一个只跑 `local.get 0; local.get 1; i32.add; halt` 的 VM expert，但快了约 1000 倍（一次 batched 矩阵乘，而不是逐步执行循环）。

### Transformer + VM 加法实验

实验设置：一个 4 层 128-dim 的 tiny decoder-only transformer，做字符级加法任务（`"23+45="` → `"68"`）。

两个变体：
- **Variant A**（纯 Transformer）：所有层都是标准 Attention + FFN
- **Variant B**（VM 增强）：第 2 层的 FFN 替换为 `FastAdderExpert`

训练集：$a, b \in [0, 49]$。测试集分桶：easy（0-9）、medium（10-49）、hard（50-127）、**OOD（128-255）**。

关键对比在 OOD 桶：纯 Transformer 在训练范围外的数字上准确率急剧下降，而 VM 增强版因为 ALU 是精确的 8-bit 加法器，对 0-255 范围内的所有输入都给出正确结果——它不是在"泛化"，它就是在做加法。

### ALU-MoE：学习一段程序

`NeuralVMMoE` 更进一步——多个 VM expert 各持有不同程序，learned router 决定每个 token 走哪个程序。

另一个实验 `ALUMoENet` 走得更远：完全不预设程序，让网络自己学。每一层是一个 `ALUMoELayer`，router 选择要执行的 ALU 操作和操作数对：

```python
class ALUMoELayer(nn.Module):
    def forward(self, a, b, acc):
        # router 输出 sigmoid bits，通过乘积匹配选择操作
        op_soft = torch.sigmoid(self.router(state) * temp)
        op_weights = product_select(op_soft, self.op_codes)  # 精确 one-hot（收敛时）

        # 所有 ALU 操作并行执行
        results = [self.add(op_a, op_b), self.sub(op_a, op_b), ...]

        # 乘积加权选择
        new_acc = (op_weights * stacked_results).sum(dim=1)
        return a, b, new_acc
```

路由用的是和 VM 相同的乘积匹配，不需要 STE。router 输出经过 sigmoid 得到软 bits，和操作编码做乘积匹配。训练初期选择是模糊的（梯度可以流过所有操作），随着 learnable temperature 升高，选择逐渐锐化为精确 one-hot。

堆叠 $N$ 层 = 学习一个 $N$ 步的程序。训练完成后可以 `describe_routing()` 查看每层学到了什么操作——这是一个可解释的、用梯度下降搜索出来的程序。

## 为什么做这个

**可微分不等于近似。** 这个 VM 对二进制输入给出数学上精确的结果。它不是在"学习"加法，它**就是**加法。但与此同时，梯度可以从 VM 的输出穿过整个执行流水线回传到输入。这在传统符号系统中是不可能的。

这打开了几个方向：

- **可解释的 expert block**：与其让 FFN 当黑箱，不如用一段可审计的 WASM 程序处理你知道可以精确计算的子任务
- **Neural program synthesis**：用梯度下降在程序空间里搜索——ALU-MoE 已经在做这件事了，每层的路由选择就是一条指令
- **可微分的硬件模拟**：同样的技术栈（乘积匹配 + ReLU ALU + one-hot MUX）可以建模任意数字电路

7,560 个参数，68 个模块，24 个 Linear 层。一个能在 GPU 上跑循环和分支的 WASM 虚拟机。全部 PyTorch，全部可微分，零近似。
