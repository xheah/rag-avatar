"""Mandarin prompts and search cues for the English sales playbook."""

import re

QUESTIONS = {
    "scenario_1": "你们的产品太贵了，类似的方案只要一半的价格。",
    "scenario_2": "你们的产品和竞争对手 X 有什么不同？",
    "scenario_3": "我们现在没有预算，半年后再联系吧。",
    "scenario_4": "我挺喜欢这个方案，但得先和经理商量才能决定。",
    "scenario_5": "我们现在用的是旧的企业系统，迁移太麻烦了，暂时不会换。",
    "scenario_6": "能直接演示吗？我只有十分钟。",
    "scenario_7": "我们先试用一个月，看看效果怎么样。",
    "scenario_8": "我们的安全团队要求你们在周五前确认是否符合这张表上的每一项要求。",
    "scenario_9": "你先发些资料过来吧。如果有兴趣，我们会联系你。",
    "scenario_10": "如果你们再降价百分之十五，我们这周就签约。",
}

COMMANDS = {
    "开始": "start", "开始练习": "start", "开始销售练习": "start",
    "结束练习": "end", "停止练习": "end",
    "重试": "retry", "再试一次": "retry", "再来一次": "retry",
    "继续": "next", "下一题": "next", "下一个场景": "next", "跳过": "next",
}
GREETINGS = {"你好", "您好", "嗨", "早上好", "下午好", "谢谢", "再见"}
RUBRIC_REQUEST = re.compile(r"(?:(?:请|能否|可以)(?:先)?|给我|告诉我|看看)*(?:评分标准|评分规则|参考答案|标准答案|正确答案)(?:是什么|吗)?[。！？?!]*")

SEARCH_CUES = (
    ("太贵|价格|报价|性价比|投资回报|回报率", "price objection"),
    ("预算|下季度|资金|时机|现在没空", "budget window"),
    ("竞品|竞争对手|同行|供应商|现有方案", "vendor comparison"),
    ("审批|批准|决策|领导|经理|管理层|商业论证", "internal approval"),
    ("迁移|切换|更换系统|旧系统|上线|回滚", "phased rollout"),
    ("需求|痛点|演示|提问|了解客户", "discovery before a demo"),
    ("试用|试点|测试|验证|成功标准|基线", "pilot success criteria"),
    ("安全|合规|认证|隐私|问卷", "security review"),
    ("跟进|后续|没回复|不回|会议纪要", "follow up"),
    ("谈判|让步|折扣|降价|签约|合同期限|付款条件", "negotiate commercial terms"),
)
PRODUCT = r"(?:确切价格|定价|可用率|可用性|SLA|费用|认证|合规|存储位置|保存期限|集成|加密|SOC ?2|GDPR)"
VERIFY = "销售手册里没有这项产品或合同的具体信息。作出承诺前，请先向相关负责人确认。"
CLARIFY = "客户主要在顾虑什么？是预算、内部审批、时间安排，还是其他原因？"
UNSUPPORTED = "销售手册里没有找到相关的例子。你可以多说一点销售场景，或者先试一道练习题。"


def lookup_terms(query):
    return " ".join(english for pattern, english in SEARCH_CUES if re.search(pattern, query))


def question_scope(query):
    coaching, *facts = re.split(r"[，,。；;]?(?:另外|还有|同时|以及|并且)", query, maxsplit=1)
    if facts and lookup_terms(coaching) and re.search(PRODUCT, facts[0], re.I):
        return "partial", coaching
    if (
        re.search(r"(?:我们|你们|贵司|这个产品|该产品|你们的产品|我们的产品).{0,28}(?:是否|能否|能不能|有|可以|保证|支持|符合|通过|满足).{0,22}" + PRODUCT, query, re.I)
        or re.search(r"(?:确切|具体|实际|目前).{0,6}" + PRODUCT + r"|(?:价格|定价|费用).{0,8}多少|多少钱", query, re.I)
    ):
        return "product_detail", query
    if re.search(r"再想想|考虑一下|不着急|不急|没准备好|等等|缓一缓", query) and not lookup_terms(query):
        return "clarify", query
    return "search", query
