# 1. 从一句答错的话追到具体节点

用户问“单次上限改到 500 了，我手里有 501 个文件，怎么传？”助手回答“每批最多 100 个，分六批”。先记下这两句原话。接下来要查清楚，旧数字是从哪里进入回答的。

本章用这条模拟记录演示排查方法。你也可以在[沙箱](http://127.0.0.1:4317/sandbox?lang=zh)运行内置示例，从最后一步的 **查看链路** 进入。内置示例生成的是方案文档，下文的检索问答需要单独导入。

## 导入一条看得见检索过程的模拟链路

在 **链路观测 → 接入应用** 创建只带 `traces:write` 权限的密钥。在本机受信任的终端把密钥放进 `EVAL_TRACE_INGEST_KEY` 环境变量，不要写入仓库。下面的请求发送三个节点，时间和评测结果均为演示数据。

```bash
curl -fsS http://127.0.0.1:4317/api/v1/traces \
  -H "Authorization: Bearer ${EVAL_TRACE_INGEST_KEY:?请先设置接入密钥}" \
  -H 'Content-Type: application/json' --data-binary @- <<'JSON'
{
  "traceId":"manual-import-501",
  "spans":[
    {"spanId":"root","name":"导入答疑","kind":"agent","environment":"simulation",
     "sessionId":"manual-import","agentVersion":"1.3","startMs":1700000000000,"endMs":1700000000800,
     "input":"单次上限改到 500 了，我手里有 501 个文件，怎么传？",
     "output":"每批最多 100 个，分六批。",
     "metadata":{"gates":[{"layer":"L1","status":"failed","checks":[{"name":"包含最新上限","passed":false}]}]}},
    {"spanId":"search","parentSpanId":"root","kind":"retrieval","name":"查询产品手册",
     "startMs":1700000000010,"endMs":1700000000200,"input":"批量导入上限",
     "output":{"documents":[{"id":"guide-v1","title":"导入旧版说明","excerpt":"每批最多 100 个"}]}},
    {"spanId":"answer","parentSpanId":"root","kind":"generation","name":"生成回复",
     "startMs":1700000000220,"endMs":1700000000780,"ttftMs":150,
     "input":"参考旧版说明，每批最多 100 个。","output":"每批最多 100 个，分六批。"}
  ]
}
JSON
```

打开[这条链路](http://127.0.0.1:4317/traces?trace=manual-import-501&lang=zh)。每条链路有一个 `traceId`，每个节点有自己的 `spanId`，父子关系靠 `parentSpanId` 建立。相同身份用同一组 ID 重试会更新原节点。要比较修复前后，给新版换一个 `traceId`，保留会话 ID 和原问题。

## 按问题查证据

1. **对话与质量** 显示用户说了 500，助手却用了 100。展开 L1 可以看到上报的失败项。L2 和 L3 没有记录，保留为“未评测”。
2. 打开[检索节点](http://127.0.0.1:4317/traces?trace=manual-import-501&tab=path&span=search&lang=zh)。查询内容与问题相关，但只返回了旧版说明 `guide-v1`。
3. 打开[生成节点](http://127.0.0.1:4317/traces?trace=manual-import-501&tab=path&span=answer&lang=zh)。输入只保留了旧上限。因此，最早可见的问题是检索返回旧资料。新版是否已入库、有没有被过滤，需要索引和筛选记录才能确认。
4. 点击 **复制链接**，把具体节点交给有权限的同事。记录待验证的修复方向，例如补充版本过滤。保留用户原话，供后面回归使用。

接自己的知识库时，分别记录查询改写、召回、重排、筛选、上下文装配和回答生成。每一步带独立 ID，写入实际可分享的查询、候选文档 ID、选取数量和片段依据。只上传最终回答时，平台无法倒推被过滤的候选。

## 找到需要改的那一层

| 需要核对的内容 | 常见位置 | 适合修改的情形 |
| --- | --- | --- |
| 角色 | `agent.json` 指向的 `role.md` | 助手的职责范围长期不清楚 |
| 工作流 | `workflow.steps` | 没等确认就执行，或先生成后检索 |
| 技能 | 声明的 `skills/*/SKILL.md` | 多个任务都漏掉同一步核对 |
| 参考材料 | 附件、检索片段、引用版本 | 本次输入有缺失或相互冲突 |

## 解释用户等了多久

示例从开始到生成请求发出用了 220 毫秒，生成节点再等 150 毫秒得到首字。链路首字等待共 370 毫秒，模型调用自身的首字等待是 150 毫秒。若根节点直接上报首字时间，平台优先展示它。多次调用里较早的内部生成也可能早于用户真正看到文字的时刻。

分析 P95 时，先按版本、来源和任务类型筛出同一组记录，再打开慢样本。排队、请求首字、后续生成、工具执行和重试分别核对。并行节点的耗时有重叠，不能简单相加。缺少时间戳就保留未知。

原生网关在 `tokenEfficiency.firstRequestComposition` 中按指令、工具定义、分角色消息、调用与返回、其他状态记录字符数和条目数。字符数不能代替 Token 数。若工具返回占比过大，缩短返回后用同一用例复测，检查关键事实是否还在。载荷被截断时，界面只展示保留下来的部分。

下一步读[第二章，归因和分诊](02-error-analysis-and-saturation.md)。
