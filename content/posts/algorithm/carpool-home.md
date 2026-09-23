---
title: 编程题：拼车回家问题
date: 2026-04-13
duration: 10min
lang: zh
hidden: true
tags: 
  - company-oppo
---

假设 Alice 和 Bob 刚下飞机，两人目前都在机场（起点 $S$）。他们想要打车分别回自己的家，Alice 的家在节点 $A$，Bob 的家在节点 $B$。

为了省钱，两人决定**先合打一辆车**，行驶到城市中的某个中间节点 $X$ 后分道扬镳。在节点 $X$ 处，两人再各自打车回自己的家。整个城市的道路抽象为一个包含 $n$ 个节点和 $m$ 条双向道路的无向图，每条道路都有固定的行驶花费 $w$。

**问：** 两人应该选择哪个节点作为“分手点 $X$”，才能使得**总打车花费最低**？求出这个最低的总花费。
*(注：他们也可以一出机场就各打各的车，此时 $X = S$；或者先一起去 Alice 家再去 Bob 家，此时 $X = A$)*

---

这道题的思路如下：假设两人在节点 $X$ 处分开，那么总花费可以表示为

$$Cost(X) = Dist(S, X) + Dist(X, A) + Dist(X, B)$$

又因为无向图中任意两点之间的最短距离是对称的（即 $Dist(X, A) = Dist(A, X)$），我们可以把问题简化为找到一个点 $X$ 使得从 $S$、$A$、$B$ 三点到 $X$ 的距离之和为最小。

---

```python
import sys
import heapq

def solve():
    input_data = sys.stdin.read().split()
    if not input_data:
        return
    
    iterator = iter(map(int, input_data))
    
    # 获取基础信息，并将节点编号转换为 0-index
    n = next(iterator)
    m = next(iterator)
    S = next(iterator) - 1
    A = next(iterator) - 1
    B = next(iterator) - 1
    
    # 2. 构建无向图（邻接表存图）
    # 在每个 u 的位置存入 (v,w) 以存储无向图的权重
    graph = [[] for _ in range(n)]
    for _ in range(m):
        u = next(iterator) - 1
        v = next(iterator) - 1
        w = next(iterator)
        # 注意：无向图一定要双向建边
        graph[u].append((v, w))
        graph[v].append((u, w))

    # 3. 核心算法：堆优化版 Dijkstra
    def dijkstra(start_node):
        # 初始化距离数组，全部设为无穷大
        dist = [float('inf')] * n
        dist[start_node] = 0
        
        # 优先队列 pq，存储格式为 (当前到达该点的最短距离, 节点编号)
        pq = [(0, start_node)]

        while pq:
            # 每次贪心地取出距离最近的节点
            current_dist, u = heapq.heappop(pq)

            # 【重要优化】如果拿出的距离已经是过时的历史数据，直接跳过
            if current_dist > dist[u]:
                continue

            # 遍历邻居节点进行“松弛”操作
            for v, weight in graph[u]:
                new_dist = current_dist + weight
                if new_dist < dist[v]:
                    dist[v] = new_dist
                    heapq.heappush(pq, (new_dist, v))

        return dist

    # 4. 枚举答案
    # 分别以三个关键点为起点，求出全局最短路
    dist_S = dijkstra(S)
    dist_A = dijkstra(A)
    dist_B = dijkstra(B)

    # 遍历所有可能的X，寻找最小总花费
    ans = min(dist_S[i] + dist_A[i] + dist_B[i] for i in range(n))
    
    print(ans)

if __name__ == '__main__':
    solve()
```

---

### 输入描述

第一行输入五个正整数 $n, m, s, t_1, t_2$（$1 \le n \le 10^5$；$n - 1 \le m \le 10^5$；$1 \le s, t_1, t_2 \le n$），代表地点的个数、边数、最开始两人玩的位置、小欧的家和小皮的家。保证 $s, t_1, t_2$ 两两不同。

此后 $m$ 行，第 $i$ 行输入三个整数 $u_i, v_i, w_i$（$1 \le u_i, v_i \le n$；$u_i \ne v_i$；$1 \le w_i \le 10^5$），表示图上第 $i$ 条道路连接地点 $u_i$ 和 $v_i$，这一段路的打车花费为 $w_i$ 元。保证图联通，没有重边。

### 输入

```
7 7 1 5 7
1 2 1
2 3 1
3 4 1
4 5 1
3 6 1
6 7 1
1 3 5
```

### 输出

```
6
```
