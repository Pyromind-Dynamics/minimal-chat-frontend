import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import { createServer } from 'vite';

test('projectPlanRounds builds rounds from plan_history even when plan_extensions is empty', async () => {
  const server = await createServer({
    server: { middlewareMode: true, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    appType: 'custom',
  });
  try {
    const { projectPlanRounds } = await server.ssrLoadModule('/src/preparation.ts');
    const rounds = projectPlanRounds({
      project_id: 'p1',
      conversation_id: 'c1',
      plan_sequence: 2,
      creation_command_id: 'cmd-1',
      plan_extensions: [],
      plan_history: [
        {
          plan_sequence: 1,
          plan: {
            goal: 'Round 1',
            stages: [{ id: 'train', kind: 'train', name: 'Train R1' }],
          },
        },
      ],
      plan: {
        goal: 'Round 2',
        stages: [{ id: 'train', kind: 'train', name: 'Train R2' }],
      },
    });
    assert.equal(rounds.length, 2);
    assert.equal(rounds[0].name, '第1轮');
    assert.equal(rounds[0].planSequence, 1);
    assert.equal(rounds[1].name, '第2轮');
    assert.equal(rounds[1].planSequence, 2);
  } finally {
    await server.close();
  }
});

test('StageWorkspace isolates round executions and renders historical plans', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {StageWorkspace} = await server.ssrLoadModule('/src/components/StageWorkspace.tsx');
    const {projectAtRound} = await server.ssrLoadModule('/src/preparation.ts');
    const plan = (task, name) => ({goal: name,
      stages: [{id: 'train', kind: 'train', name, enabled: true}],
      tasks: [{id: task, stage_id: 'train', kind: 'train_run', name: task, inputs: [], outputs: []}],
      edges: [], resources: []});
    const project = {project_id: 'p', plan_sequence: 2, creation_command_id: 'cmd',
      plan: plan('new-task', 'Current round'),
      plan_history: [{plan_sequence: 1, plan: plan('old-task', 'Historical round')}]};
    const snapshot = {conversation_id: 'c', status: 'idle', timeline: [], task_runs: {}, project,
      experiment_executions: [1, 2].map(id => ({run_id: `old-${id}`, project_id: 'p',
        plan_sequence: 1, stage_id: 'train', task_id: 'old-task', task_name: 'Old training',
        state: 'succeeded', report_state: 'ready', role_id: 'main'}))};
    const current = renderToStaticMarkup(createElement(StageWorkspace, {snapshot}));
    assert.match(current, /尚未执行/);
    assert.doesNotMatch(current, /Old training/);
    const historical = renderToStaticMarkup(createElement(StageWorkspace, {
      snapshot: {...snapshot, project: projectAtRound(project, 1)}}));
    assert.match(historical, /Historical round/);
    assert.match(historical, /已完成/);
    assert.doesNotMatch(historical, /Current round/);
  } finally { await server.close(); }
});

test('same-round repair replaces failed Train and keeps its original preparation', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {projectPlanRounds, projectAtRound} = await server.ssrLoadModule('/src/preparation.ts');
    const train = {id:'train', kind:'train', enabled:true};
    const plan = {stages:[train, {id:'dev', kind:'eval', enabled:true}]};
    const project = {plan_sequence: 6, plan, plan_history:[
      {plan_sequence: 1, plan},
      {plan_sequence: 2, plan:{stages:[{id:'data',kind:'dataset',enabled:true},
        {...train, enabled:false, placeholder:true}]}},
      {plan_sequence: 3, plan, replaced_in_round:true},
      {plan_sequence: 5, plan, replaced_in_round:true},
    ]};
    const rounds = projectPlanRounds(project);
    assert.deepEqual(rounds.map(r => r.planSequence), [1,6]);
    assert.deepEqual(rounds[1].preparation,{planSequence:2,stageIds:['data']});
    assert.equal(projectAtRound(project,3).plan,plan);
  } finally { await server.close(); }
});

test('deleted development rounds leave gaps and the dialog requires a fresh preview', async () => {
  const server = await createServer({server: { middlewareMode: true, ws: false },
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const { projectPlanRounds } = await server.ssrLoadModule('/src/preparation.ts');
    const plan = {stages: [{id: 'train', kind: 'train', name: 'Train'}]};
    const rounds = projectPlanRounds({plan, plan_sequence: 10, deleted_rounds: [1, 3],
      plan_history: [{plan_sequence: 4, plan}]});
    assert.deepEqual(rounds.map(round => round.name), ['第2轮', '第4轮']);
    const {DeleteConversationDialog} = await server.ssrLoadModule('/src/components/DeleteConversationDialog.tsx');
    const base = {title: 'Test', projectNames: [], pending: false, error: null};
    const render = preview => renderToStaticMarkup(createElement(DeleteConversationDialog, {...base, preview}));
    assert.match(render(null), /disabled=""[^>]*>确认删除/);
    const preview = {confirmation: 'new', online: true, delete_paths: ['/output'], registered_in_workspace: [],
      registered_outside_workspace: [], plan_input_paths: [], referenced_by_other_plans: []};
    const blocked = render({...preview, blocked: '请先点击「取消并暂停」，再删除会话。'});
    assert.match(blocked, /暂时无法删除会话/);
    assert.match(blocked, /取消并暂停/);
    assert.match(blocked, />关闭</);
    assert.doesNotMatch(blocked, /下线飞轮并删除项目|确认删除|将被删除|重试清理/);
    const html = render(preview);
    assert.doesNotMatch(html, /预计释放空间|暂时无法核实/);
    assert.match(html, /将删除.*\/output/);
    assert.match(html, /下线飞轮并删除项目/);
    assert.match(html, /已采纳的模型会保留/);
    assert.match(html, /其他会话引用的目录内文件也会被删除/);
    assert.doesNotMatch(html, /其他项目引用的文件会自动保留/);
  } finally { await server.close(); }
});

test('cleanup shows the latest Storage failure as text even after a failed retry', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {DeleteConversationDialog} = await server.ssrLoadModule('/src/components/DeleteConversationDialog.tsx');
    const render = (error: string | null) => renderToStaticMarkup(createElement(DeleteConversationDialog, {
      title: 'Test', projectNames: [], pending: false, error,
      cleanupStatus: {status: 'failed', deleted_count: 0, failed_count: 1,
        error: 'Storage 删除目录失败（delete，HTTP 403）AccessDenied'},
    }));
    assert.match(render(null), /删除目录失败.*HTTP 403.*AccessDenied/);
    const retry = render('Storage 查询目录失败（file_list，HTTP 502）<gateway>');
    assert.match(retry, /查询目录失败.*HTTP 502.*&lt;gateway&gt;/);
    assert.doesNotMatch(retry, /AccessDenied|<gateway>/);
    assert.match(retry, /重试清理/);
  } finally { await server.close(); }
});

test('a disabled Train placeholder alone does not merge independent rounds', async () => {
  const server = await createServer({server: {middlewareMode: true, ws: false},
    optimizeDeps: {noDiscovery: true, include: []}, appType: 'custom'});
  try {
    const {projectPlanRounds, projectAtRound} = await server.ssrLoadModule('/src/preparation.ts');
    const train = {id: 'fit', kind: 'train', enabled: true};
    const previous = {plan_sequence: 3, plan: {stages: [
      {id: 'inspect', kind: 'eval', enabled: true},
      {...train, enabled: false, placeholder: true},
    ]}, plan_extensions: [
      {approved: true, added_stage_ids: [], supersedes_task_ids: ['old-task']},
      {approved: false, added_stage_ids: [], supersedes_task_ids: ['keep-task']},
    ]};
    const project = {plan_sequence: 8, plan: {stages: [train]}, plan_history: [previous],
      baseline: {run_id: 'latest'}, route_evidence: 'current route'};
    assert.deepEqual(projectPlanRounds(project).map(round => round.planSequence), [3, 8]);
    const earlier = projectAtRound(project, 3);
    assert.equal(earlier.baseline, undefined);
    assert.equal(earlier.route_evidence, undefined);
    assert.deepEqual(earlier.superseded_task_ids, ['old-task']);
  } finally { await server.close(); }
});
