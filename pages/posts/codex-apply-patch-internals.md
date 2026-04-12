---
title: Codex 是怎么编辑文件的：apply_patch 源码拆解
date: 2026-04-11
duration: 18min
lang: zh
hidden: true
---

[[toc]]

一个直觉上很简单的问题：让 LLM 修改一个文件，最好的方式是什么？

最朴素的方案是让模型输出整个文件的新内容。但这显然不行——一个 3000 行的文件改一行，你不会想让模型重新生成 2999 行不变的内容。那用 unified diff？行号是个麻烦事，模型经常数错。`sed` 命令？一旦涉及多行替换和特殊字符就是噩梦。

OpenAI 的 Codex CLI（codex-rs）给出了一个不同的答案：发明一套新的 patch 格式，完全不需要行号，定位全靠上下文匹配。我读了它的源码，发现这背后是一条从格式设计到模糊匹配到沙箱执行的完整流水线，每一层的设计决策都有明确的理由。

## 先看模型输出什么

当 Codex 的模型决定修改文件时，它输出的既不是 shell 命令，也不是 unified diff，而是这样一段文本：

```
*** Begin Patch
*** Add File: hello.txt
+Hello world
*** Update File: src/app.py
*** Move to: src/main.py
@@ def greet():
-print("Hi")
+print("Hello, world!")
*** Delete File: obsolete.txt
*** End Patch
```

`*** Begin Patch` / `*** End Patch` 是信封。中间是一组文件操作，每个以 header 开头：`Add File` 创建新文件，`Delete File` 删除文件，`Update File` 修改已有文件（可选附带 `Move to` 做重命名）。

Update 操作里，`@@` 引入一个 chunk。`@@` 后面可以跟一个上下文标记（比如函数名 `def greet()`），帮助定位。chunk 内部和 unified diff 类似：` ` 开头是上下文行，`-` 是要删的，`+` 是要加的。

但关键区别在这里：**没有行号**。没有 `@@ -3,7 +3,6 @@` 这种东西。工具需要自己在源文件里找到这些行在哪。

这个设计选择是整个系统的起点——因为放弃了行号，所以需要模糊匹配；因为需要模糊匹配，所以需要一整套定位引擎。后面的一切都从这里长出来。

## 怎么解析这段文本

格式确定了，下一步是解析。Codex 在 `apply-patch/src/parser.rs` 里手写了一个逐行状态机。解析结果是一个 `Vec<Hunk>`：

```rust
pub enum Hunk {
    AddFile { path: PathBuf, contents: String },
    DeleteFile { path: PathBuf },
    UpdateFile {
        path: PathBuf,
        move_path: Option<PathBuf>,
        chunks: Vec<UpdateFileChunk>,
    },
}
```

其中 `UpdateFileChunk` 是最重要的结构：

```rust
pub struct UpdateFileChunk {
    pub change_context: Option<String>,  // @@ 后面的上下文标记
    pub old_lines: Vec<String>,          // 源文件中应该存在的行
    pub new_lines: Vec<String>,          // 替换后的行
    pub is_end_of_file: bool,            // 是否锚定到文件末尾
}
```

注意 `old_lines` 和 `new_lines` 的含义——它们不只是 `-` 行和 `+` 行。上下文行（空格开头）**同时出现在两者中**。比如 patch 里写：

```
@@
 foo
-bar
+BAR
 baz
```

解析出来的 `old_lines` 是 `["foo", "bar", "baz"]`，`new_lines` 是 `["foo", "BAR", "baz"]`。这样做的好处是，后面做匹配时可以用 `old_lines` 整体去源文件里找，找到了就整段替换成 `new_lines`，不需要再区分哪些行是上下文、哪些行是变更。

解析器还有一个有意思的细节。它有 Strict 和 Lenient 两个模式，默认是 Lenient。因为 GPT-4.1 有个毛病——它经常把 patch 输出成 heredoc 包裹的形式：

```json
["apply_patch", "<<'EOF'\n*** Begin Patch\n...\n*** End Patch\nEOF\n"]
```

模型以为命令会经过 shell 解释，但实际上 `local_shell` 用的是类似 `execvpe(3)` 的方式直接执行，heredoc 会被当成字面字符串。Lenient 模式检测并剥离 `<<EOF` / `<<'EOF'` / `<<"EOF"` 包裹，让这种情况也能正常工作。与其教模型改行为，不如在解析器里兜底。

## 怎么在源文件中定位要替换的位置

解析完成后，我们手上有一组 `UpdateFileChunk`，每个包含 `old_lines`（源文件中应该存在的若干行）和 `new_lines`（替换后的内容）。现在的问题是：`old_lines` 在源文件的哪个位置？

这就是 `seek_sequence` 函数要解决的事。它在 `apply-patch/src/seek_sequence.rs` 里，大约 110 行，是整个系统最精巧的部分。

```rust
pub fn seek_sequence(
    lines: &[String],    // 源文件所有行
    pattern: &[String],  // 要匹配的行（old_lines）
    start: usize,        // 从哪一行开始搜索
    eof: bool,           // 是否从文件末尾开始匹配
) -> Option<usize>       // 返回匹配到的起始行号
```

直觉上最简单的做法是精确匹配——在源文件中找到和 `old_lines` 完全一致的连续行。但模型的输出不总是完美的。行尾可能多一个空格，缩进可能用了 tab 而不是空格，甚至可能把 `"` 输出成了 `"`（Unicode 花引号）。如果只做精确匹配，这些小偏差都会导致 patch 失败。

所以 `seek_sequence` 实现了 4 级递进的匹配策略，按严格度从高到低依次尝试：

**第一级，精确匹配**。逐行比较，完全相同才算命中：

```rust
for i in search_start..=lines.len().saturating_sub(pattern.len()) {
    if lines[i..i + pattern.len()] == *pattern {
        return Some(i);
    }
}
```

大多数情况下，这一步就够了。匹配不上时继续往下。

**第二级，忽略行尾空白**。对每一行做 `trim_end()` 后比较。这解决了 trailing whitespace 差异——编辑器和模型经常在行尾留下不一致的空白。

**第三级，忽略两端空白**。对每一行做 `trim()` 后比较。这进一步容忍了缩进差异。模型有时会弄错缩进级别，但代码内容本身是对的。

**第四级，Unicode 标点归一化**。这是最宽松的一级——把各种 Unicode 字符映射回 ASCII 等价物：

```rust
fn normalise(s: &str) -> String {
    s.trim().chars().map(|c| match c {
        // 各种破折号 → ASCII '-'
        '\u{2010}'..='\u{2015}' | '\u{2212}' => '-',
        // 花引号 → 直引号
        '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' => '\'',
        '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' => '"',
        // 特殊空格 → 普通空格
        '\u{00A0}' | '\u{2002}'..='\u{200A}'
        | '\u{202F}' | '\u{205F}' | '\u{3000}' => ' ',
        other => other,
    }).collect()
}
```

这处理的是一个真实存在的问题——LLM 的训练数据里混有大量带有 typographic punctuation 的文本（比如书籍、文档），模型有时会把源码中的 ASCII 字符替换成对应的 Unicode 变体。注释说这类似 `git apply` 忽略 minor byte-level differences 的行为。

四级策略依次尝试，一旦某一级匹配成功就立即返回。优先使用最严格的匹配，只有在必要时才放宽条件。这是一个很好的工程权衡——既保证了精确修改的正确性，又给模型输出中不可避免的小偏差留了余地。

还有一个细节：`eof` 参数。如果 chunk 标记了 `*** End of File`，搜索会从文件末尾开始而不是从 `start` 开始。这确保了"在文件末尾追加内容"这种常见场景能准确定位到正确位置，而不是匹配到文件中间某个恰好相同的片段。

## 找到位置后怎么替换

定位问题解决了，接下来是替换。这分两步完成。

第一步，`compute_replacements` 遍历所有 chunk，调用 `seek_sequence` 定位每个 chunk 的 `old_lines`，生成替换指令列表：

```rust
// 每个元素：(起始行号, 要删除的行数, 替换为的新行)
let mut replacements: Vec<(usize, usize, Vec<String>)> = Vec::new();
```

这里有个重要的设计：如果 chunk 带有 `change_context`（`@@` 后面的文本，比如 `@@ class BaseClass`），会**先**用 `seek_sequence` 找到这个上下文标记的位置，然后从它之后开始搜索 `old_lines`。这解决了一个常见问题——源文件中可能有多处相似的代码片段，光靠 `old_lines` 本身无法区分。`@@` 标记起到了"先跳到大致位置"的作用，缩小了搜索范围。

甚至可以堆叠多个 `@@`：

```
@@ class BaseClass
@@   def method():
 context line
-old code
+new code
```

每个 `@@` 进一步缩小搜索范围，直到定位到唯一的位置。

对于纯插入（`old_lines` 为空），插入点默认在文件末尾。还有一个边界处理：如果 `old_lines` 最后一个元素是空字符串（代表文件末尾的换行符），精确匹配可能失败（因为解析源文件时会 pop 掉末尾的空行），这时会去掉这个空元素重试。

第二步，`apply_replacements` 拿到替换列表后，**从后往前**依次应用：

```rust
fn apply_replacements(
    mut lines: Vec<String>,
    replacements: &[(usize, usize, Vec<String>)],
) -> Vec<String> {
    for (start_idx, old_len, new_segment) in replacements.iter().rev() {
        for _ in 0..old_len {
            lines.remove(start_idx);
        }
        for (offset, new_line) in new_segment.iter().enumerate() {
            lines.insert(start_idx + offset, new_line.clone());
        }
    }
    lines
}
```

从后往前是关键。如果从前往后，每次插入或删除都会改变后续行的索引，所有后续替换的位置都会错位。从后往前则不会——后面的替换不影响前面的索引。这是文本编辑器里的标准技巧。

## 算完了，但先不急着写

到这一步，我们已经知道了每个文件要怎么改。按理说直接 `fs::write` 就行了。但 Codex 在这里多做了一层——安全检查。

`assess_patch_safety` 函数接收整个 patch 的变更描述，返回三种结论之一：

- **AutoApprove**：patch 只涉及允许写入的路径，且平台沙箱可用。直接执行。
- **AskUser**：patch 涉及敏感路径，暂停等用户确认。
- **Reject**：patch 为空，或者明确违反用户策略。直接拒绝。

判断逻辑考虑几个维度：用户配置的审批策略（`Never` / `OnRequest` / `UnlessTrusted` 等）、修改的文件是否在允许写入的目录内、是否有可用的平台级沙箱（macOS 的 Seatbelt / Linux 的 landlock）。如果用户显式开了 `DangerFullAccess` 模式，所有检查跳过直接通过。

这道检查挡在解析/匹配（纯计算）和实际写入（副作用）之间。在确认安全之前，没有任何文件会被修改。

## 写入不是在当前进程做的

通过安全检查后，你可能以为下一步就是在当前进程里调 `fs::write`。并不是。Codex 的做法是让 codex 进程 **fork 自身**来执行写入：

```rust
SandboxCommand {
    program: exe.to_string_lossy().to_string(),
    args: vec![
        "--codex-run-as-apply-patch".to_string(),
        req.action.patch.clone(),
    ],
    cwd: req.action.cwd.clone(),
    env: HashMap::new(),  // 清空环境变量
}
```

子进程以 `codex --codex-run-as-apply-patch <patch>` 的方式启动，在沙箱约束下运行。`env: HashMap::new()` 刻意清空了所有环境变量，避免泄漏 API key 之类的敏感信息。

这个自调用设计把"决定做什么"和"执行写入"分成了两个进程。主进程负责模型交互、patch 解析、安全评估；子进程只负责在沙箱里往文件系统写东西。即使子进程 crash 或被 kill，主进程的状态不受影响。

子进程内部走的还是同一套代码——`apply_patch()` → `parse_patch()` → `apply_hunks_to_files()`。只不过这次是在沙箱环境里执行的。

`apply_hunks_to_files` 本身很直白：

```rust
fn apply_hunks_to_files(hunks: &[Hunk]) -> anyhow::Result<AffectedPaths> {
    for hunk in hunks {
        match hunk {
            Hunk::AddFile { path, contents } => {
                fs::create_dir_all(parent)?;  // 自动创建父目录
                fs::write(path, contents)?;
            }
            Hunk::DeleteFile { path } => {
                fs::remove_file(path)?;
            }
            Hunk::UpdateFile { path, move_path, chunks } => {
                let new_contents = derive_new_contents_from_chunks(path, chunks)?;
                match move_path {
                    Some(dest) => {
                        fs::write(dest, new_contents)?;  // 写新路径
                        fs::remove_file(path)?;           // 删旧文件
                    }
                    None => fs::write(path, new_contents)?,
                }
            }
        }
    }
}
```

写完后输出 git 风格的摘要（`A` 添加 / `M` 修改 / `D` 删除），通过 stdout 返回给主进程。

## 最后一道防线：拦截 shell 调用

还有一个边界情况需要处理。模型不一定总是乖乖用 `apply_patch` 工具，它可能试图通过 `exec_command`（shell 执行）来调用 `apply_patch`。如果放任这种行为，前面所有的安全检查都会被绕过。

所以 shell handler 里有一个拦截器。当检测到 shell 命令实际上是 `apply_patch` 调用时，会把它重定向到正式的 apply_patch 流程：

```rust
pub async fn intercept_apply_patch(command: &[String], ...) -> ... {
    match codex_apply_patch::maybe_parse_apply_patch_verified(command, cwd) {
        MaybeApplyPatchVerified::Body(changes) => {
            // 记录警告，告诉模型别这样做
            session.record_model_warning(
                "apply_patch was requested via {tool_name}. \
                 Use the apply_patch tool instead of exec_command."
            ).await;
            // 然后走正常的 apply_patch 流程（包括安全检查）
        }
        MaybeApplyPatchVerified::NotApplyPatch => {
            // 不是 apply_patch，放行
            Ok(None)
        }
    }
}
```

`record_model_warning` 会在下一轮对话中提醒模型用正确的方式调用。拦截 + 教育，两手都抓。

## 回过头来看

整个 `apply_patch` 系统的核心洞察其实就一个：**为 LLM 设计的 diff 格式不需要行号**。

传统 diff 工具面向确定性的程序——`git diff` 输出的行号是精确的，`patch` 命令可以直接按行号定位。但 LLM 不是确定性程序，它对行号的感知是模糊的、不可靠的。Codex 的方案放弃了行号，转而用内容匹配定位，然后用 4 级渐进式模糊匹配来容忍模型输出中不可避免的小偏差。

代码组织上，每一层只做一件事：`parser.rs` 把文本变成结构化的 `Hunk`，`seek_sequence.rs` 在源文件中定位 `old_lines` 的位置，`lib.rs` 的 `compute_replacements` + `apply_replacements` 把定位结果变成文件变更，`safety.rs` 决定能不能执行，`runtimes/apply_patch.rs` 在沙箱里实际写入。数据沿着 `patch text → Hunk → ApplyPatchAction → SandboxCommand → fs::write` 的方向单向流动，每一步都有明确的输入输出。

这种"为 AI 重新设计工具接口"的思路值得注意。不是让模型去适应已有的工具（unified diff、sed），而是从模型的能力边界出发，设计一种它能可靠输出的格式，然后在工具侧做足容错。
