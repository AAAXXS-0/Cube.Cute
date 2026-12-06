# Cube.Cute 开发工作区约定

本文件只约束 `Cube.Cute/` 工作区。开发文档在 `Cube.Cute-docs/`（`docs` 分支），外层目录是设计区，不改动。

## 范围与文档

- 教学实现只按 `Cube.Cute-docs/study-agent-teaching-agentarts/docs/development/` 下的文档开发：00-start、01-contract、04-teaching-agentarts、05-acceptance、06-agent-tools、07-progress、08-teaching-service-integration。其他角色和其他项目的开发文档不属于本工作区，不据其改动实现。
- 改动只落在 `Cube.Cute/` 内。教学包代码在 `agentarts/`，联调样例在 `agentarts/examples.json` 与 `agentarts/fixtures/`。
- 需要改文档时先说明，由负责人决定是否在 `docs` 分支更新。

## 本地模型与外部服务

- 不得自行启动任何本地模型运行时或服务（llama.cpp、ollama、vLLM 等），也不得自行下载模型文件或运行包。需要真实模型时，先说明要跑什么、占用多少资源，得到用户明确同意后再执行。
- 默认验证方式只用脚本假模型和本机回环端口：`py -3 -B -m unittest discover -s agentarts/tests`、`py -3 -B -m agentarts.run execute <case> --mock`。
- 真实模型的调用配置来自环境变量，见 `agentarts/local.env.example`。凭据不写入仓库。

## 进度与交付

- 截止时间以负责人给出的为准，优先保证自用版可交付流程跑通。
- 每项实现提交时给出可复跑的输入、观察到的结果和仍待打通的接口。
- AgentArts 平台审核通过前，教学步骤由本仓库的应用服务执行（`agentarts.run execute` 与 `agentarts.run serve`），平台接入暂缓。
