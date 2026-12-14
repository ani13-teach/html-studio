# HTML Studio

在 Windows 本机生成、编辑和预览 HTML 的浏览器工具。可对比多个模型供应商的输出，也可运行缓存用量审计和固定题目测试。

## 启动

需要 Windows、PowerShell 和 Node.js 22 及以上版本，无需安装 npm 依赖。

~~~powershell
git clone https://github.com/ani13-teach/html-studio.git
cd html-studio
.\启动.cmd
~~~

启动器打开浏览器，默认地址为 http://127.0.0.1:3210。也可在终端运行：

~~~sh
npm start
~~~

## 使用

1. 添加供应商，填写协议类型、接口地址、API Key 和模型。
2. 输入页面需求，选择一家或多家供应商，开始生成。
3. 在编辑区修改代码并预览，结果保存到所选本地文件夹。
4. 从历史记录重新打开作品，或继续修改已有结果。

支持 OpenAI Chat Completions、Responses、Anthropic Messages 和 Gemini 协议。代理可选跟随系统、直连或手动 HTTP／HTTPS 代理。

## 模型测试

- **缓存审计**：连续请求相同前缀，记录供应商返回的缓存与用量字段。
- **降智检测**：向所选模型发送题目，按答案格式判分，并导出结果。
- **探针检测**：复用已配置的供应商并行检测模型身份、随机数指纹、分词器和降智，支持模型 ID 匹配与模型库更新。
- [日志合并与统计方法](降智检测日志合并与统计方法.md)：合并多批结果、处理错误样本。
- [探针检测与模型匹配说明](探针检测与模型匹配说明.md)：匹配规则、新模型更新步骤和命令。

测试会调用所配置的 API 并消耗额度。成绩反映对应题目、参数和接口的表现；服务商报告的模型名和用量字段保留在结果中。

## 数据与密钥

- 配置和历史默认在 `data/`，HTML 默认保存在 `results/`。
- `HTML_STUDIO_DATA_DIR` 可指定数据目录，`PORT` 可更改监听端口。
- API Key 使用 Windows 当前用户的数据保护功能保存，换账号后需要重新填写。
- 提示词和生成请求会发送到所选供应商。生成的 HTML 可包含脚本，打开或分享前请检查内容。
- 服务仅监听本机回环地址，不提供远程部署入口。

## 开发

~~~sh
npm test
~~~

单元与接口测试使用本地样本。浏览器测试入口为 `npm run test:ui`，额外环境要求见 [测试脚本](tests/browser-smoke.mjs)。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

项目代码采用 [MIT](LICENSE)。[测试证书](tests/fixtures/proxy-test-cert.pem) 与配套密钥仅用于本地 HTTPS 测试，不用于生产服务。
