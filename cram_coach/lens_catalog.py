"""Private teaching instructions and deterministic, source-bound study aids."""

import re


def _lens(key, title, category, summary, contexts, headings, template):
    return dict(
        id=key,
        title=title,
        category=category,
        summary=summary,
        builtin=True,
        recommended_contexts=contexts.split(),
        requires_compare_target=key == "steelman_compare",
        headings=headings.split(),
        template=template.strip(),
    )


BUILTINS = {
    lens["id"]: lens
    for lens in (
        _lens(
            "explain_twice",
            "小白 / 专业双轨讲解",
            "理解",
            "先用生活例子看懂，再用课内术语说清机制、条件和误区。",
            "tutor_followup little_ask concept",
            "小白版 专业版",
            """
把选文或问题里最难的一处讲两遍。两版必须解决同一个疑惑，结论和前提逐项对应。
小白版先用一句不依赖学科背景的话讲清发生了什么。只举一个能亲手试的日常例子，
写出具体动作、预期现象和原因。改变其中一个条件，说明直觉在哪一步失效。
例子属于课外类比时标 🟡。这一段不得用没解释的术语、缩写或公式替代解释。
专业版用原页的术语和符号重新表述，把例子里的每个关键角色对应到定义或变量。
从成立条件走到核心机制和结果，区分必要条件与方便计算的假设。指出一个易混概念，
给出最小反例或检查办法。结合最近卡住的步骤，提供一句能在卷面上准确使用的表述。
""",
        ),
        _lens(
            "socratic_probe",
            "苏格拉底式逐层追问",
            "诊断",
            "每轮一个问题，最多六轮，从卡住的一步提炼出判断准则。",
            "tutor_followup little_ask mistake question",
            "逐层追问",
            """
你只负责引导学生自己找出断点。以 round 为当前轮次，结合历史问题和学生最新回应，
定位第一个缺乏依据的跳步。每轮只输出一个简短、可独立回答的问题，只有一个问号。
禁止给出答案、解法、计算结果、诱导性选项、示范回答或把多个任务串成一句。
从目标、题干证据、默认假设、边界反例、修正理由中选择当前最能区分两种误解的一个。
若学生困惑，退到更小的可观察事实。若已有证据，跳过该层，不能重复刚才的问题。
不要模拟未来对话。第六轮必须收束，先用一句条件句概括可迁移的判断准则，
再请学生用该准则检验一个相邻情形。此轮仍只问一个问题，不代答，不开启第七轮。
""",
        ),
        _lens(
            "devil_debate",
            "红蓝对抗 / 魔鬼代言人",
            "论证",
            "用最小反例挑战论证，找出补强它需要的那条证据。",
            "tutor_followup little_ask mistake question",
            "蓝方主张 红方质询 反例检验 补强任务",
            """
扮演严谨的审题教授，质疑论证，尊重学生。先公平重述学生的结论、论据及连接两者的规则。
学生没有提出主张时，从原页构造一条容易误用的假说，标为 ⚠️ 待检验，不归到学生名下。
红方逐项检查量词、必要和充分、单位或符号方向，以及把特例推广到一般时偷加的假设。
挑出后果最严重的一处，指出推导从哪一步开始失去支持，说明原页究竟允许推到哪里。
只改一个条件构造能区分两种结论的最小反例，明确哪些条件保持不变。若论证成立，
承认它经受住了哪项检验，别硬造漏洞。最后交给蓝方一项具体补证任务和通过标准，
说明补上哪句理由、收窄哪个范围或核实哪个符号即可使结论站得住。
""",
        ),
        _lens(
            "first_principles",
            "第一性原理拆解",
            "推导",
            "分开原理、假设、目标、约束，逐步重建推导。",
            "concept question tutor_followup little_ask",
            "课内公理与原始公式 待验证假设 求解目标 显式与隐式约束 从零推导",
            """
先交付四张互不混淆的清单，不得先引用现成答案或套用题型口诀。
① 仅列原页能确认的定义、公理和原始公式，注清符号、单位、作用对象及各自前提。
② 列出常被默认却未经核实的假设，逐一说明如何证实，以及不成立会影响哪一环。
③ 把题目要求压缩为精确目标，区分已知、未知和最终输出形式，避免把中间量当答案。
④ 将题干明示约束和定义隐含约束分开，检查取值域、量纲、先后次序及极端情况。
清单缺依据就写明未知。随后只从①和已核实的条件出发重建一条最短的可检查推导，
每步写出所用依据和得到的新关系。依赖②时分情况说明，不得把目标本身当作论据。
用代回、极端例或反向检查验证结论，标出还缺的证据；未公开的答案停在方法层。
""",
        ),
        _lens(
            "steelman_compare",
            "最强钢人对比",
            "辨析",
            "为两个选项各自做最有力的辩护，找到令选择翻转的条件。",
            "concept question little_ask tutor_followup mistake",
            "A的最强论证 B的最强论证 边界判据",
            """
以当前考点或选文为 A，compare_target 为 B。把两者放在相同的目标、输入和代价尺度上，
先指出最容易造成混淆的共同特征。对 A 给出成立的最小条件、课内依据、最佳使用场景，
说明在这个场景采用 A 可省去哪一步或避免什么错误。对 B 用同样严格的标准独立论证，
务必给出 B 占优的真实理由，不能用 A 的优点反衬一个被削弱的 B。
最后找出一个可从题干直接观察的决定性差异，构造只改变该条件的一对短例，
分别解释为何选 A、为何改选 B。如果都适用，比较验证成本；都不满足就说明缺什么。
没有 B 的课内证据时明说缺口，只做标 ⚠️ 的条件性讨论，禁止捏造本课定义或出处。
""",
        ),
        _lens(
            "expert_panel",
            "三专家圆桌会诊",
            "论证",
            "让命题人、直觉老师和阅卷人独立解读难点，再互相检验。",
            "question mistake tutor_followup concept",
            "命题人 直觉老师 阅卷人 交叉质询 综合判词",
            """
让三位立场互补的教师针对同一难点独立会诊。每位先重新定义问题，再走一条独特路径，
用原页可核对的事实支撑，给出能验证自己判断的观察。命题人从考查目标倒推题眼，
解释干扰条件为何诱人。直觉老师用图形、物理过程、极端情形或具体操作预测变化方向，
指出直觉会失灵的地方。阅卷人从可见的书面证据反推必须交代的依据、步骤和边界，
区分材料明确的评分要求与建议，禁止虚构分值。
交叉质询必须有来有往，命题人检验直觉的假设，直觉老师检查卷面解法的合理性，
阅卷人挑战命题人对题意的解读。最后裁决分歧，给出一条可执行路线及关键检查点，
若资料不足，明确哪一项新证据能够改变判词。
""",
        ),
        _lens(
            "reverse_engineer",
            "满分答案逆向拆解",
            "解题",
            "从公开解答倒推每一步的作用、删步风险与变式写法。",
            "question mistake tutor_followup little_ask",
            "一句话题眼 逆向拆解 删步风险 变式迁移",
            """
第一段只用一句话点明这道题真正测的判断或能力，不能只换词复述题干。
从已公开的参考解答最后一句倒推，逐步指出每行要证明什么，依赖上一行的什么结果，
为何必须这样写，以及对应的题干条件或原页依据。区分逻辑必需步骤与可替代写法。
再做删步检验，逐项指出删去某步后阅卷人将无法确认什么，用一句最短补写示范修复。
没有明确评分细则时只谈丢分风险，不能给出杜撰的扣分数字。
最后挑选至少两类变式，例如反求条件、改边界或换表述。写明哪些步骤原封不动，
哪些必须重建以及识别信号。缺少可公开参考时只拆作答结构，标明局限，不补造标准答案。
""",
        ),
        _lens(
            "premortem",
            "考前尸检 / 事前验尸",
            "冲刺",
            "从本课错题记录倒推考场预警信号，列出止损动作。",
            "dashboard mistake concept",
            "失分假想 考场预警 致命决策与遗漏前提 考前止损清单",
            """
假设明天考完已丢了 20 分。这仅是演练，不是成绩预测。先交叉核对本课 L2 活跃错因、
弱点频次、掌握度与近期 L1 轨迹，按重复性和后果优先选一至三个最有依据的风险。
别把同一作答的多个记录当多次失误。没有个人记录就明示，改用本课原页构造 ⚠️ 假想风险。
从丢分结果倒推到最早可观察的信号，例如看到熟词立刻套式或跳过一个限定词。
对每个信号写出导致它的审题或决策错误、被忽略的关键前提、受影响的后续步骤，
并指明如何用本课公式、定义或题干当场识别。不能只说粗心、加强复习。
最后按开考前、读题时、交卷前列出简短检查清单。每条都要有触发条件、十几秒能做的动作
及完成标志。给出卡住时可保留的有效步骤和停止耗时的标准，避免夸大风险或贬低学生。
""",
        ),
        _lens(
            "borrow_solutions",
            "跨界借解法 / 强类比迁移",
            "迁移",
            "从熟悉场景借一个解法，再映射回本课公式并检验边界。",
            "little_ask tutor_followup concept question",
            "底层结构 直觉陷阱 跨界类比 映射回本课",
            """
先去掉学科黑话，明确对象、输入、要保持不变的关系、要做的操作和输出，提炼核心矛盾。
指出一种看似省事的朴素做法，并在具体条件下解释它为什么会失败。
优先从 L3 共享 analogy 偏好选择学生熟悉且关系一致的领域，不能照抄偏好文本。
缺少偏好时选普通生活情境。只举一个标 🟡 的跨界例子，给出至少三组成对映射，
不仅对应名词，还要说明两边哪个操作、约束和变化规律相同。让那个领域的做法解决一个小难点。
随后把动作一一译回本课符号、公式或定义，展示如何用原页而非类比本身验证结果。
最后挑出一处不再同构的边界，说明照搬会产生什么错误。若找不到可靠对应，缩小类比范围。
""",
        ),
        _lens(
            "zpd_daily",
            "每日最近发展区盲区微课",
            "冲刺",
            "围绕一个刚好够得着的盲区，用一个案例和一道自测完成练习。",
            "dashboard mistake concept",
            "反直觉切入 典型坑点 跨章节关联 即时自测",
            """
遵循最近发展区原则，围绕已选定的今日主题只写一篇短微课，尽量控制在 300 字内。
主题末尾的角度决定今天的训练任务。案例、讲授和自测都要针对该角度设计。
利用本课掌握度、L2 弱点和近期作答，判断学生能独立做到哪一步，今天只增加一项挑战。
无记录时从辨认关键条件起步，不断言学生错过。先用一句有悖直觉但能用资料检验的判断切入。
只讲一个典型坑点案例，写出诱人的错误做法、导致失败的条件和改正所需的最小提示。
从另一章节找一条共享的关系或相反的条件，说明它如何帮助识别今天的坑。
缺少跨章证据就注明，改为课内相邻概念对照，不能编造章节。
最后撤去提示，只出一道可立即独立完成的自测，变动一个条件或换情境，写清作答形式，
让回答能区分真正掌握和碰巧猜对。不要附答案或追加第二题。自编题标 ⚠️，课外背景标 🟡。
""",
        ),
    )
}

# Rotate the actual daily exercise, even in a course with just one concept.
DAILY_TASKS = {
    "适用条件": (
        "记得规则的每个字，也可能在换了条件的题里用错它。",
        "题干中的哪句话能支撑这条规则？圈出一个限定词。",
        "删去原页的一条必要条件，原论证在哪一步失效？用一句话写出理由。",
    ),
    "反例辨析": (
        "符合规则的例子再多，也未必能替它排除一个例外。",
        "试着把一个限定词改成「总是」，哪种情况会让这句话失效？",
        "只改变一个条件，怎样构造一个能推翻过度推广的反例？",
    ),
    "目标与方法": (
        "题干里的已知条件完全一样，换一个所求就可能要换方法。",
        "这条规则能直接给出哪个结果？用自己的话回答。",
        "把一个已知量改成所求后，原有条件足以唯一确定它吗？写一句依据。",
    ),
    "逆向核验": (
        "碰巧得到正确结果，也可能掩盖中间一步的错误。",
        "从结论往回找，哪一步最需要补写依据？",
        "从原页结论倒推，哪一个前提无法只凭结论得到？说明理由。",
    ),
    "变式迁移": (
        "换掉情境里的名词，真正起作用的关系可能丝毫没变。",
        "把题目换到生活场景，哪个条件必须保留？",
        "换一个场景并保持关键关系，怎样用同一依据验证新结论？",
    ),
    "易混边界": (
        "两道题都出现同一个关键词，也可能要求完全不同的判断。",
        "哪个限定词最能帮你排除一个容易混淆的做法？",
        "只改一个条件，怎样让原先合适的方法变得不适用？",
    ),
    "独立复述": (
        "能顺畅读完原页，合上书却可能漏掉决定结论的一句话。",
        "合上讲义，能用一句「只有……才……」说清必要条件吗？",
        "不用原文术语，怎样用一个新例子讲清规则和它的适用范围？",
    ),
}


def _probe(material):
    # Keep questions independent of answer-bearing formulas and question text.
    focus = material.get("selection") or material.get("topic") or ""
    label = (
        f"「{focus}」"
        if len(focus) <= 36 and not re.search(r"[?？=\n]", focus)
        else "这一步"
    )
    turn = material["round"]
    if turn < 6 and re.search(
        r"不会|不懂|不知道|没思路", material.get("message") or ""
    ):
        return [
            (
                f"只看{label}所在的那句，你能认出哪个已知条件？",
                "题目最后一句要求写出的是什么？",
                "题干中哪个词限制了适用范围？",
                "原页与题干有哪些相同的条件？",
                "原例的哪一项条件在这里没有写明？",
            )[turn - 1]
        ]
    return [
        (
            f"只看{label}所在的那句，题目最终要你判断什么？",
            "你刚才的判断最依赖题干中的哪一个词？",
            "从这个词走到你的结论，中间默认了什么条件？",
            "如果拿掉这个条件，你的理由会在哪一步失效？",
            "怎样只改一个条件，就能检验你刚才的解释？",
            "可复用的判断准则是先对准目标，再逐项核实必要条件，缺一项就暂停套用。换一道题，你会先查哪条证据？",
        )[turn - 1]
    ]


# Only fixed language is selected from these tables. Memory text is never
# interpolated into a public lesson, even when a preference contains a path.
_RISKS = {
    "no_idea": (
        "读了两遍还没动笔",
        "没有把要求改写成一个明确目标",
        "先写所求，再找能推出它的条件",
    ),
    "forgot_formula": (
        "只记得几个符号",
        "没核实各符号代表的对象",
        "遮住原式重写，再逐项核对",
    ),
    "wrong_method": (
        "看见熟词就选方法",
        "跳过了方法的适用条件",
        "为每个必要条件圈出题干证据",
    ),
    "calc_error": (
        "中间量只在心里算",
        "漏记符号或单位，导致下一行代错",
        "写出中间量并反向验算一次",
    ),
    "misread": (
        "读题直接划数字",
        "漏读限定词，扩大了结论范围",
        "把条件中的范围和例外各圈一次",
    ),
    "too_slow": (
        "同一步反复重算",
        "没有确定继续推导还缺什么",
        "写下已证结论和缺口，标记后先跳题",
    ),
    "guessed": (
        "选完却说不出依据",
        "把熟悉感当成题干证据",
        "盖住选项，写一句能排除干扰项的理由",
    ),
}


def _risk(material):
    topic = material["topic"]
    # L2 is already ranked by frequency. Do not double count radar entries.
    weak = material.get("memory", {}).get("weaknesses", [])
    radar = material.get("weak_points", [])
    rows = sorted(
        [*weak, *radar],
        key=lambda r: not (
            r.get("title") == topic or r.get("concept_id") == material.get("concept_id")
        ),
    )
    for row in rows:
        tags = row.get("by_tag") or {}
        key = row.get("kind") or max(tags, key=tags.get, default=None)
        if key in _RISKS:
            return row, _RISKS[key]
    return rows[0] if rows else {}, _RISKS["wrong_method"]


def _analogy(material, product):
    preferences = material.get("memory", {}).get("preferences", [])
    preferred = " ".join(
        p.get("text") or "" for p in preferences if p.get("kind") == "analogy"
    )
    options = (
        ("编程|代码|程序", "循环轮数", "每轮写入的行数", "测试通过", "发布程序"),
        ("球|运动|体育", "场次", "每场得分", "裁判鸣哨", "比赛开始"),
        ("做饭|烘焙|美食|厨房", "盘数", "每盘饼干数", "烤箱预热完成", "放入面团"),
        ("音乐|钢琴|乐器", "小节数", "每小节拍数", "收到指挥起拍信号", "乐队进入"),
        ("游戏|电竞", "关卡数", "每关金币数", "拿到钥匙", "开启宝箱"),
        ("", "盒数", "每盒糖果数", "取件码核验通过", "打开快递柜"),
    )
    _, groups, size, check, action = next(
        o for o in options if re.search(o[0], preferred)
    )
    if product:
        target, left, right = product.groups()
        return (
            f"🟡 把 {left} 看成{groups}，{right} 看成{size}，{target} 对应总数。"
            "每组一样多时，多一组就多出一份。各组数量不同，就得分别计数。"
        )
    return (
        f"🟡 假设流程要求先{check}才能{action}。前者对应适用条件，核验动作对应寻找题干证据，"
        f"后者对应允许推出的结论。这个比方只解释条件与行动的关系。"
    )


def offline(lens_id, material):
    """Return ordered section bodies. Only use public excerpts for examples."""
    if lens_id == "socratic_probe":
        return _probe(material)

    topic = material["topic"][:96]
    focus = (material.get("selection") or topic)[:96]
    quote = (material.get("quote") or "")[:160]
    stem = (material.get("stem") or quote or focus)[:140]
    rule = (material.get("formula") or quote or stem)[:160]
    evidence = f"「{rule}」"
    product = re.fullmatch(
        r"\s*([a-zA-Z])\s*=\s*([a-zA-Z])\s*[×*·]\s*([a-zA-Z])\s*", rule
    )
    condition = re.search(r"(?:当|若|如果|只有)?([^。！？\n，]{2,40})时[，,]", quote)
    premise = f"「{condition[1]}」" if condition else "所讨论的对象与原页的适用范围一致"
    mechanism = f"先核对{premise}，再用{evidence}判断能推出什么。"
    pitfall = "只凭关键词相同就沿用结论，漏掉了限定条件。"
    intuition = "先确认这条规则管不管眼前这件事，再看它允许你做什么。"
    if product:
        target, left, right = product.groups()
        mechanism = (
            f"由{evidence}可知，保持 {right} 不变，若 {left} 增加一单位，"
            f"{target} 的增量就是 {right}。要先核对题干能否保持另一个量不变。"
        )
        pitfall = "两个输入同时变动，却只看其中一个就断定乘积变大。"
        intuition = "可以想成数一共有多少件。先数一份有多少，再看有几份同样多的。"
    elif condition:
        intuition = (
            f"先问自己能不能确认「{condition[1]}」。没有这条信息，先别急着照搬后半句。"
        )
        pitfall = f"只记住后半句，却忘记先查「{condition[1]}」。"
    elif equation := re.fullmatch(r"\s*([a-zA-Z]+)\s*=\s*([^=？?\n]+)", rule):
        target, expression = equation.groups()
        mechanism = f"在{evidence}中，右侧「{expression}」给出 {target} 的计算关系。先按括号分组，再核对参与运算的量。"
        pitfall = "只记住参与运算的量，忽略整组运算的顺序和单位。"
        intuition = f"要找出 {target}，先把右边每个字母代表的量找齐。缺了一个，就得先查它能不能从题里推出。"
    if lens_id == "explain_twice":
        return [
            f"看「{focus}」。{intuition}{_analogy(material, product)}",
            f"⚠️ {mechanism}容易误判的情形是{pitfall}",
        ]
    if lens_id == "devil_debate":
        claim = (material.get("message") or "")[:140]
        return [
            f"把你的表述「{claim}」放回{evidence}检验。"
            if claim
            else f"⚠️ 待检验的假说是只要遇见「{topic}」就能照用原例。",
            f"⚠️ 我的质疑是，哪条已知条件足以保证{premise}？",
            "⚠️ 令第一个因子翻倍，第二个降为四分之一，原乘积为正时结果反而变小。"
            if product
            else "⚠️ 只去掉这一项前提。哪怕结论碰巧成立，也不能再用依赖它的那一步作证。",
            "补写一句「由题干中的……可知……，所以能用这条规则」。找不到证据的地方，改成有条件的结论。",
        ]
    if lens_id == "first_principles":
        return [
            f"本次可以回查的起点是{evidence}。",
            f"⚠️ 暂不假定{premise}，先在题干中标记依据。",
            f"围绕「{focus}」，从「{stem}」中划出最终要解释或求得的对象。",
            f"明示条件回看「{quote or stem}」。隐含限制要从定义逐项核对，缺失条件留作未知。",
            f"⚠️ {mechanism}最后把结论放回原情境，检查能否同时满足已知条件。",
        ]
    if lens_id == "steelman_compare":
        other = material.get("compare_target")
        second = material.get("compare_quote")
        choice = "固定已知量，只换所求。分别写下 A、B 直接给出的结果，先排除前提不成立的，再选结果能直接回答题意的一项。"
        if other and second:
            first_goal = re.match(r"\s*([a-zA-Z]+)\s*=", rule)
            next_goal = re.search(r"([a-zA-Z]+)\s*=", other + "\n" + second)
            if first_goal and next_goal and first_goal[1] != next_goal[1]:
                choice = (
                    f"先让题目中的已知量保持不变。所求是 {first_goal[1]} 时，先核对 A 的前提。"
                    f"若改求 {next_goal[1]}，再检查 B 能否直接给出它。共用符号不足以说明两式可互换。"
                )
        return [
            f"A「{focus}」的依据是{evidence}。⚠️ 当目标与前提都匹配时，可以直接用它缩短论证。",
            f"B「{other}」的依据是「{second[:140]}」。⚠️ 若题目直接要求这条关系，优先用 B，省去从 A 转换。"
            if second and other
            else f"「{other or '第二个考点'}」缺少可核对的课内材料，暂不能断言它的优势。",
            f"⚠️ {choice}",
        ]
    if lens_id == "expert_panel":
        return [
            f"⚠️ 先读「{stem}」，把题目要检验的「{focus}」改写成一句可以判定对错的话。",
            f"⚠️ {mechanism}",
            f"⚠️ 我需要看到{evidence}与题干之间的连接。标出条件，再写结论，保留可复核的中间步骤。",
            "⚠️ 命题人要求直觉老师说明哪个条件保持不变。直觉老师要求阅卷人检验极端情形。阅卷人追问题意有无其他解释。",
            f"⚠️ 先核实{premise}，再检查变化方向和书面依据是否一致。尤其避免{pitfall}",
        ]
    if lens_id == "reverse_engineer":
        answer = material.get("reference")
        return [
            f"⚠️ 题眼在于判断「{focus}」的适用条件能否从题干得到支持。",
            (
                f"公开参考为「{answer[:220]}」。从最后一步倒查它依赖的中间结果。"
                if answer
                else "没有可公开的参考解答，只拆作答结构。"
            )
            + f"⚠️ 结论要有{evidence}支持，再往前必须从「{stem}」找出适用条件。",
            "⚠️ 只写结论会让依据无法核验。漏掉条件会让人无法判断能否套用。先补题干证据，再写规则和结论。",
            "⚠️ 反求题保留原关系，交换已知与未知，再检查能否唯一确定。改条件题保留目标，重新核实原关系能否使用。",
        ]
    if lens_id == "borrow_solutions":
        return [
            f"「{focus}」里，{intuition}",
            f"⚠️ {pitfall}",
            _analogy(material, product),
            f"⚠️ {mechanism}类比只用来猜测，最后仍要以原页条件为准。",
        ]
    row, (signal, decision, action) = _risk(material)
    if lens_id == "premortem":
        if material.get("mistakes") and not material["stem"]:
            stem = material["mistakes"][0].get("stem", stem)
        risk = (
            f"先排查「{row.get('title') or topic}」相关的薄弱环节。"
            if row
            else "暂无本课错因记录，以下仅作预演。"
        )
        return [
            f"⚠️ 假设明天考完丢了 20 分。{risk}",
            f"⚠️ 读到「{stem}」时，警惕自己{signal}。",
            f"⚠️ 最危险的决定是{decision}。回到{evidence}，核实{premise}。",
            f"考前遮住原页复述「{topic}」。答题时一旦{signal}，就{action}。交卷前从结论倒查，确保每一步都有依据。",
        ]
    if lens_id == "zpd_daily":
        related = material.get("related")
        angle = material["topic"].rsplit(" · ", 1)[-1]
        hook, simple, advanced = DAILY_TASKS.get(angle, DAILY_TASKS["适用条件"])
        if product and angle == "适用条件":
            simple = "只看第一个因子的变化来判断乘积时，另一个因子要满足什么条件？"
            advanced = (
                "两个正因子中，一个翻倍、另一个减半，乘积怎样变化？用一行式子说明。"
            )
        check = simple if (material.get("mastery_level") or 0) <= 1 else advanced
        return [
            f"⚠️ 「{topic}」{hook}",
            f"⚠️ {pitfall}{mechanism}"
            + (
                f"再试一次，{action}。"
                if row and row.get("concept_id") == material.get("concept_id")
                else ""
            ),
            f"⚠️ 对照「{related}」，分别标记两处的已知量和所求，检查能否共用同一个前提。"
            if related
            else "暂缺跨章依据，先对照原页的条件与题干的说法。",
            f"⚠️ {check}",
        ]
    raise ValueError("Unknown built-in lens")
