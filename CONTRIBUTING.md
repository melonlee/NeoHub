# Contributing to NeoHub · 参与贡献

Use Node 24. Run `npm ci`, `npm run build` and `npm test`. To exercise the local scripted gallery, run `npm run demo`. Neither the demo nor the default contract tests need CCB or an API key.

Start with [open issues](https://github.com/melonlee/NeoHub/issues) or propose a small change. A bilingual template, a reproducible deployment note or a test for a missing conversation case makes a good first contribution. Describe your scenario, narrowly scoped change and verification in the PR. Keep English and Chinese UI in sync. Database changes need both SQLite and MySQL migration tests. Use synthetic data only. Follow [security reporting](SECURITY.md) for sensitive issues.

By submitting original code, you agree to license that contribution under [Apache-2.0](LICENSE). Identify third-party materials and their licenses separately. Do not attach binaries, runtime sources, real conversations or configuration files.

请从一个具体场景开始，提交小范围 PR，并写明验证方法。涉及界面请提供中英文，涉及数据迁移请同步验证两种数据库。只用合成数据，不上传运行时、密钥、聊天记录或安装包。原创代码按 Apache-2.0 贡献，第三方内容另列来源及授权。

## Template submissions · 模板投稿

Use the [paired paper club examples](examples/templates) as a starting point. Include both `name.neohub.json` (Chinese) and `name.en.neohub.json` (English). Include a starter question, one concrete output and a way to check it in your PR. The catalog is built from reviewed files at build time and has no external registry. Keep group names and section names within 20 characters, agent names and tags within 12. Use original text only. Test import with a private group, then run `node --test tests/release.test.mjs`.

请同时提交中英文模板，说明第一个问题、产物和验收方法。先在私密小组试导入。维护者检查格式、指令、隐私、权利和场景可复现性，合并后随下一版进入内置目录。

## First contributions · 入门任务

- Add a bilingual template and test its imported notes.
- Add a minimal ambiguous phrase and its unambiguous counterexample to the group tests.
- Document one verified deployment environment with a clean startup and recovery check.
