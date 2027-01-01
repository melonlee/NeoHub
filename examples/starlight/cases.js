// Local examples only. All output is fixed and uses synthetic data.
export const cases = {
  papers: {
    name:'AI 论文研读', title:'研究规范 · Evidence rules', agent:'Iris',
    description:'复核合成实验的结论。Check a synthetic experiment.',
    note:'标注数据集、对照组和局限性。合成样本共 20 条，基线 12 条正确，方案 A 为 15 条。Report the dataset, baseline and limitations. On 20 synthetic cases, the baseline got 12 right and A got 15.',
    prompt:'@Iris 研究规范要求说明哪些局限性？ What limitations do our evidence rules require?',
    answer:'本次只测了 20 条合成样本。不能推断真实表现。Only 20 synthetic examples were tested. Real-world performance is unknown.',
    file:'evidence.md',
    content:'# 证据记录 · Evidence note\n\n合成数据 · Synthetic dataset (n=20)\n\n- Baseline 12/20 (60%)\n- A 15/20 (75%)\n\n限制 · A small synthetic sample cannot establish generalization.\n',
    follow:'review.md', followContent:'# 复核清单 · Review\n\n- [ ] 独立样本 / Independent data\n- [ ] 固定划分 / Fixed split\n- [ ] 复现实验 / Replication\n',
  },
  builders:{
    name:'周五开发小组', title:'验收清单 · Acceptance criteria',agent:'Forge',
    description:'一起做计数器。Build a shared counter prototype.',
    note:'计数器从零开始，支持加一和清零。Start at zero and support Add and Reset.',
    prompt:'@Forge 计数器的验收清单有哪些？ What are the counter acceptance criteria?',
    answer:'初始值为零，点两次加一后为二，清零后为零。Start at zero, add twice for two, then reset to zero.',
    file:'counter.html',
    content:'<!doctype html><meta charset="utf-8"><title>Counter</title><style>body{text-align:center;font:22px system-ui;background:#fff8ea}output{display:block;font-size:88px}button{font:inherit;background:#134ad5;color:white;padding:12px;border:0;border-radius:12px;margin:6px}</style><h1>计数器 · Counter</h1><output id="n">0</output><button onclick="n.value=Number(n.value)+1">加一 · Add</button><button onclick="n.value=0">清零 · Reset</button>',
    follow:'checks.md',followContent:'# 验收清单 · Counter checks\n\n- [ ] 初始值 / Start = 0\n- [ ] 加两次 / Add twice = 2\n- [ ] 清零 / Reset = 0\n',
  },
}
