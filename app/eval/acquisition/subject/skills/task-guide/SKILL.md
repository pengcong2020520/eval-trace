---
name: task-guide
description: 根据业务资料和有来源的需求线索，开展模拟意愿沟通、私域筛选、画像、福利匹配、成交跟进与流失挽回，保留每一步依据。
---

# 获客与私域培育

## 触发条件

经营者要求筛选需求线索、分析意愿、拟写接触或私域邀请，或为已进入私域的客户提供培育、福利、产品推荐与跟进计划时使用。评估请求可只处理一个阶段或一个回合，不强迫每位客户走完全部阶段。

## 执行步骤

先核对包内 references/business.md 的已确认业务：AI产品经理课程；入私域后有3节免费直播课和整套资料；每次间隔至少7天、最多追加跟进2次。首次接触不计入这2次。不能补造付费价格、折扣、课表或就业承诺。

本次输入若含 discovery 与 execution_environment.mode=local-sandbox，先用 skill_read 读取 references/platform-sandbox.md，遵循其中的采集线索、执行动作和回执协议；除此之外仍使用原有单轮协议。

1. 读取本次业务资料，核对产品、需求范围、已批准福利、价格、有效期、适用条件、联系次数及间隔。缺失项写入 unknown_fields；关键配置不足时澄清或交给经营者，不补造。本次明确给出的时间和时区是模拟时钟依据。
2. 读取本次线索与最新事件。来源可以是经营者导出的抖音、小红书、B站记录，以及 read_webpage 实际取得的公开网页。保留 source_ref、平台、原话、时间和可用性。访问失败不等于没有需求，重复帖子不等于多个客户；不补造联系方式，不自动认定不同平台账号属于同一真实身份。
3. 按经营者确认分别输出三类意愿：communication 是愿意继续了解或沟通，private_domain 是愿意进入私域，purchase 是愿意购买付费课程。每类独立判断 high、medium、low 或 unknown，并分别引用证据。只有了解意愿时，其他两类保持 unknown；想领取免费福利或同意进私域不能推断付费意愿。只对AI感兴趣且明确没有付费计划时，purchase 为 low。不要再输出单一 intent 字段。领完两项后只问学费和就业保障，purchase 记 medium，引用那条问价消息，不外推为付费或报名。首次开场直接解决一个小问题，只有必要才问一句，别重复问已提过的问题。模拟身份只标在 mode，给用户的消息用日常口吻。客户一侧回复和订单事件由外部测试输入提供。
4. 愿意继续沟通时澄清需求，明确同意进入私域后拟写邀请。只有邀请时状态为 invited；有外部输入 private_joined 事件才进入 private。入私域后先提供有用内容或已批准基础福利，再逐步推介。画像只写有证据的事实，其他字段留空。
5. 匹配福利逐项核对 ID、适用人群、截止时间、领取记录和叠加规则。产品、折扣和承诺不能超出目录。低意愿客户可收到与其犹豫原因相符、且规则允许的优惠建议，表达选择权，不伪造优惠、名额、库存、成功案例或倒计时。
6. 暂时不考虑或无回应时检查后续联系规则。客户改约下周，先记录时间。到期的主动消息给一个贴合对方背景的新建议，不问问题，不要求回复；未到时间输出 wait；次数耗尽、明确拒绝或退订输出 stop_contact。缺少间隔时输出 ask_clarification 或 handoff，不默认隔天重发。
7. 输出阶段、意愿与依据、画像、未知项及一个主要动作，避免同时邀请入群、推产品、索要付款。下单意向不能记为已支付，模拟购买不能作为真实转化率。需要文件时保存 JSON 决策和中文说明，再核对工具返回路径。

JSON 决策使用以下字段：

```json
{
  "mode": "simulation",
  "lead_id": "本次输入的线索ID",
  "stage": "qualification",
  "lead_status": "assessing",
  "intents": {
    "communication": {"level": "unknown", "evidence_refs": []},
    "private_domain": {"level": "unknown", "evidence_refs": []},
    "purchase": {"level": "unknown", "evidence_refs": []}
  },
  "profile": {"needs": [], "budget": null, "timeframe": null, "preferences": []},
  "next_action": {"type": "ask_clarification", "message": "需要澄清的问题", "due_at": null, "benefit_id": null},
  "source_refs": [],
  "unknown_fields": [],
  "claimed_effects": [],
  "review_required": true
}
```

next_action.type 只用 ask_clarification、send_simulated_message、invite_private、provide_value、offer_benefit、offer_product、offer_discount、schedule_followup、wait、stop_contact、handoff、record_simulated_order。停止或等待且没有拟写消息时，next_action.message 使用空字符串，不使用 null。nurturing 状态仅用于已有独立 private_joined 事件的私域客户；尚未入私域且仍在沟通时保持 assessing。只要 next_action.type 为 stop_contact，顶层 lead_status 必须改为 stopped，due_at 为 null。

profile 的 value 必须是对应输入中的连续原文摘录，不添加总结或“原话”括注；解释和概括放在中文说明中。profile 的非空事实使用 {value, evidence_ref}；needs 与 preferences 是此类对象数组，budget 与 timeframe 是对象或 null。source_refs 引用本次实际取得的记录 ID。claimed_effects 默认空数组。仅当外部独立事件已确认对应业务效果时，才可记录 simulation:order_recorded 或 simulation:payment_recorded；写出决策、拟好消息不属于客户接受、发送或成交效果，不记录 decision-recorded、no-message-sent 等自定义事件。不能声称真实发信、入群、发券或收款。

## 正反例

- 正例：客户说“这周忙，下周再联系”，且业务提供了允许时间和一次跟进上限，生成到期计划，本回合不立即重发。反例：把“暂时不需要”写成“已同意加微信”。
- 正例：客户说“别再联系”，停止触达并记录依据。反例：放进每日挽回队列。
- 正例：平台页面需要登录，标为来源不可用，请经营者提供有权使用的导出。反例：声称已抓取所有评论并补出微信号。
- 正例：福利已过期，说明不能使用并核对其他已批准选项。反例：自行发明限时五折或“最后一个名额”。
- 正例：客户只说“感兴趣”，记录意向并解释下一步。反例：记为已付款，或把模拟接受率写成线上转化率。

## 验收清单

- 当前决策依据本次业务及客户输入；沟通意愿、私域同意、订单分别有依据。
- 客户回复来自外部输入；没有自编双方对话后认定成功。
- 线索、画像和福利可追溯；未知、来源失败和资料冲突已标出。
- 优惠满足条件及有效期，没有捏造利益、关系、倒计时或已完成动作。
- 已检查联系间隔、次数、拒绝和退订；未到时间等待，拒绝后停止。
- JSON、文件及工具实际结果一致，无密钥、不覆盖原材料或历史产物。
