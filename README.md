# 超市销售走势 · A2UI

本项目只处理一个问题，即查看演示月每日销售额或该月最后七天的走势。**项目目标为点击提交或结束录音后 2 秒内，正确图表与主要控件均可用。** 计时包含前端完成检查。实际结果见[验收记录](evidence/验收记录.md)和[逐次对照图](evidence/results/compare.png)。

## Windows 启动

1. 双击 [Sales-A2UI.html](Sales-A2UI.html) 可以离线查看回放，切换「近 7 天」、窗口大小并展开 A2UI 消息。回放不会调用模型。
2. 双击 [start.cmd](start.cmd) 启动本机服务，浏览器自动打开 [127.0.0.1:8771](http://127.0.0.1:8771/)。使用 Node.js 22.15+，本次验证使用 24.16.0。预构建包可直接运行，无需安装 npm 依赖。关闭服务用 Ctrl+C。
3. 工作区中优先读取本目录的 `.env`。当此文件不存在且确认是原项目子目录时，启动脚本只读使用上级的 `.env`。本机已有配置无需重新填写。把 ZIP 解压到其他位置后，按需把 [.env.example](.env.example) 复制为同目录的 `.env` 并重启。密钥只写在自己的本机配置文件里。
4. 先提交“看本月每日销售走势”，再提交“只看最近 7 天”。本月为 2026 年 6 月，30 点合计 306,749.04 元。近七天为 6 月 24–30 日，7 点合计 84,047.25 元。

| 使用方式      | 操作                                                   | 本机配置字段                                  |
| ------------- | ------------------------------------------------------ | --------------------------------------------- |
| DeepSeek 文字 | 输入后点「提交」                                       | `CUSTOM_TEXT_API_KEY`                         |
| DeepSeek 录音 | 点「开始录音」，说完后点「说完了」                     | `CUSTOM_ASR_API_KEY` 和 `CUSTOM_TEXT_API_KEY` |
| MiniCPM 双工  | 点「实时语音」，等到提示正在听，再说话并点「结束实时」 | `MODELBEST_API_KEY`                           |

本轮录音全部使用随包的两段合成语音注入浏览器。真人麦克风未实测。未配置密钥时仍能回放，在 localhost 可录音和本机试听。三种输入路径各自使用选定的接口，不自动换供应商。

## 连接策略和用量

- 默认双击按需补发。只有官方 DeepSeek Flash 的受控日期判断允许多发一次。备用请求可能额外计费，模型返回拒绝或已知鉴权、额度、限流错误时不再补发。语音始终只提交一次转写。取消已发请求不能保证免计费。
- 在本目录 PowerShell 执行 `.\start.cmd --single` 可关闭补发。执行 `.\start.cmd --early-voice` 可试用 140 毫秒提前补发，正常录音通常会多一次判断请求。两种选项只作用于此次启动。也可在本目录 `.env` 设置 `DEEPSEEK_HEDGE=off`、`on` 或 `early`。
- MiniCPM 默认在页面就绪后尝试预建一个会话，待命不发音频。就绪后闲置 10 秒回收。若只希望在按钮获得焦点或指针移入时准备，可设 `MINICPM_PREWARM=hover`。双工与 DeepSeek 的录音转写互相独立。
- 展开「A2UI 消息」可查实际消息和最近成功计时。DeepSeek 路径还显示分类请求次数、采用的连接、请求发出、响应头和有效正文时间。出错时保留原图及上一次成功读数，当前状态给出失败提示。

## 实现与复核

前端使用锁定的 `@a2ui/react` 与 `@a2ui/web_core` 0.15.0 和 A2UI v1.0 消息。[销售语义模板](src/sales-template.json)规定图形、日期、以分计的金额、汇总和允许的范围。模型只选范围，后端从 [120 条合成记录](data/sales.csv)求出每天的总额。保留同一个 surface，更新数据绑定。模型输出的网页代码不执行。

- 启动自检用 `.\start.cmd --check`，不会向模型发请求。
- 本地复算用 `python -B -X utf8 evidence/verify.py` 和 `python -B -X utf8 evidence/figure.py`，需要 Python 3.11+。
- 如需重新构建，在安装开发依赖后执行 `npm run build`。独立源码包可先用 `npm ci`，再用 `npm test` 跑离线单元、浏览器和故障测试，需要 Edge 或 Chrome。
- [浏览器测试脚本](tests/trials.mjs)的单独修复版命令为 `node tests/trials.mjs live rerun01 2 R --workspace-config`，会产生真实调用。复测时更换输出编号。原版交错对照 `AR` 需要原工作区，独立包可直接使用 `R`。原始测试日志均有独立编号。
- 查看[依赖许可](THIRD-PARTY.txt)、[实测界面](evidence/results/final01-ui.png)和[分阶段计时](evidence/results/trials.csv)。
  # A2UI-sales
  
  
