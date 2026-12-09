import type { DashboardQuery } from './dashboardContract';

export function dashboardAuthoringPrompt(projectId: string, query: DashboardQuery) {
  return `请为当前 Project ${JSON.stringify(projectId)} 的研发节点生成或修订 RSI 动态 HTML 看板。` +
    '先读取 stage-dashboard skill，然后使用 product_versions action="inspect_dashboard"，提供唯一 command_id，' +
    `arguments=${JSON.stringify(query)}，核对真实 catalog、能力和数据结构；` +
    '只使用壳提供的 pyromind SDK 与运行时上下文绑定数据，不把任务 ID、Cookie、密钥或数据快照写死进 HTML。' +
    '完成后按 inspect 返回的契约使用 product_versions action="register_dashboard" 登记同一节点模板。' +
    '本次只生成和登记展示看板，不提交或重跑 Dataset、Train、Eval，不修改工作流和执行计划。';
}
