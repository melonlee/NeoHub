# Contributing to NeoHub · 参与贡献

Use Node 24. Run `npm ci`, `npm run build` and `npm test`. To exercise the local scripted gallery, run `npm run demo`. Neither the demo nor the default contract tests need CCB or an API key.

Start with [open issues](https://github.com/melonlee/NeoHub/issues) or propose a small change. A bilingual template, a reproducible deployment note or a test for a missing conversation case makes a good first contribution. Describe your scenario, narrowly scoped change and verification in the PR. Keep English and Chinese UI in sync. Database changes need both SQLite and MySQL migration tests. Use synthetic data only. Follow [security reporting](SECURITY.md) for sensitive issues.

By submitting original code, you agree to license that contribution under [Apache-2.0](LICENSE). Identify third-party materials and their licenses separately. Do not attach binaries, runtime sources, real conversations or configuration files.

请从一个具体场景开始，提交小范围 PR，并写明验证方法。涉及界面请提供中英文，涉及数据迁移请同步验证两种数据库。只用合成数据，不上传运行时、密钥、聊天记录或安装包。原创代码按 Apache-2.0 贡献，第三方内容另列来源及授权。
