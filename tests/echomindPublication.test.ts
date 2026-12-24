import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  executionOrder, supportsQuickDebug, indexPublishedRounds, type ReleaseVersion,
} from '../src/echomindPublication.ts';
import {planDifferences, planSections} from '../src/publicationDetails.ts';
import type {GraphRun, ProjectNode, ProjectNodeInputBinding} from '../src/echomindRuntime.ts';

function node(type: string, input?: string, binding?: ProjectNodeInputBinding): ProjectNode {
  return {
    id: type, title: type, type, status: 'ready', launch_mode: 'standard', executor: type + '_runtime',
    config: {[type + '_runtime']: {}}, outputs: {}, policies: {},
    inputs: input && binding ? {[input]: {artifact_type: 'dataset', schema_ref: '', required: true, binding}} : {},
  };
}

test('quick debug requires one standard train with a replaceable batch including direct training', () => {
  const source = {kind: 'run_input', name: 'source_batch'} as const;
  const direct = node('train', 'train_dataset', source);
  const dataset = node('dataset', 'source_batch', source);
  const train = node('train', 'train_dataset', {kind: 'node_output', node_id: 'dataset'});
  const evaluation = node('evaluator');
  assert.ok(supportsQuickDebug([direct, evaluation]));
  assert.ok(supportsQuickDebug([dataset, train, evaluation]));
  for (const invalid of [[dataset, direct], [train], [direct, train], [dataset, dataset, train],
    [{...direct, executor:'custom'}], [node('train', 'train_dataset', {kind: 'run_input'})]]) {
    assert.equal(supportsQuickDebug(invalid), false);
  }
  const edges = [{source:'dataset', target:'train'}, {source:'train', target:'evaluator'}];
  assert.deepEqual(executionOrder([evaluation, train, dataset], edges), [dataset, train, evaluation]);
});

test('version review highlights training and reward changes without including unrelated config values', () => {
  const training = (steps: number) => ({...node('train'), config: {train_runtime: {workflow: {nodes: [
    {data: {nodeType: 'ModelTrainGRPONode', config: {max_steps: steps, wandb_api_key:'unused-value'}}},
  ]}}}});
  const evaluation = {...node('evaluator'), config: {evaluator_runtime: {
    checkpoint_mode: 'all_saved', native_evaluation: {config: {frozen_reward: {manifest_sha256:'manifest'}}},
  }}};
  const graph = (steps: number) => ({nodes: [training(steps), evaluation], edges: []});
  const fields = new Map(planSections(graph(120)).flatMap(section => section.facts.map(row => [row.label, row.value] as const)));
  assert.equal(fields.get('训练方式'), 'GRPO');
  assert.equal(fields.get('Reward'), '已冻结的项目评分规则');
  const diff = planDifferences(graph(240), graph(120));
  assert.deepEqual(diff, [{label:'Train · 最大训练步数', before:'240', after:'120'}]);
  assert.ok(!JSON.stringify([...fields, diff]).includes('unused-value'));
  assert.deepEqual(planDifferences(graph(120), graph(120)), []);
});

test('assign published rounds by model aliases and reuse boundaries with microsecond precision', () => {
  const versions = [
    {version:1, published_at:'2026-12-24T00:00:00Z', release_ids:['shared']},
    {version:2, published_at:'2026-12-24T00:01:00.000005Z', release_ids:['shared', 'promoted']},
  ] as ReleaseVersion[];
  const run = {run_id:'second', round_no:2, execution_mode:'published', release_id:'shared',
    created_at:'2026-12-24T08:01:00.000005+08:00'} as GraphRun;
  const result = indexPublishedRounds(versions, [
    {...run, run_id:'third', release_id:'promoted', round_no:3},
    {...run, run_id:'debug', execution_mode:'debug'},
    {...run, run_id:'before-release', created_at:'2026-12-23T00:00:00Z'},
    {...run, run_id:'first', round_no:1, created_at:'2026-12-24T00:01:00.000004Z'},
    run,
  ]);
  assert.deepEqual(result.versions.map(item => [item.first_round, item.run_ids]), [[1,['first']], [2,['second','third']]]);
  assert.deepEqual([...result.byRun], [['first',1], ['second',2], ['third',2]]);
});

test('release assets resolve within a node and prove shared Reward by the frozen manifest', () => {
  const training = node('train');
  training.config.train_runtime = {
    workflow: {nodes: [{data: {nodeType: 'RewardItemBuilderCustomNode', config: {entry:'/workspace/frozen/score.py', name:'Quality'}}}]},
    replay_binding: {assets: {'/workspace/frozen/manifest.json':'same'}},
  };
  const evaluation = node('evaluator', 'validation_dataset', {kind:'literal', value:'/workspace/audio/validation.jsonl'});
  const graph = (digest: string, path = '/workspace/score.py') => ({nodes: [training, {...evaluation, config: {
    resources:[{name:'语音识别验证集',uri:'/workspace/audio/validation.jsonl'}],
    evaluator_runtime:{native_evaluation:{
      config:{frozen_reward:{directory:'/frozen', manifest_sha256:'same'}},
      dataset_sha256:digest, script_uri:path, script_sha256:'fixed',
      ranking_order:['accuracy'], plan_sequence:7,
    }},
  }}], edges: []});
  const fields = planSections(graph('a'))[1].facts;
  assert.equal(fields.find(item => item.label === '评测集')?.value, '语音识别验证集');
  assert.match(fields.find(item => item.label === 'Reward')!.value, /Quality.*共用/);
  const change = planDifferences(graph('a'),graph('b','/workspace/v2/score.py'));
  assert.equal(change.length,2);
  assert.match(change[0].after!, /内容已更新/);
  assert.match(change[1].after!, /路径变更，内容相同/);
  training.config.train_runtime = {};
  assert.ok(!JSON.stringify(planSections(graph('a'))[1].facts).includes('Quality'));
});

test('two evaluators keep separate datasets and unrecorded legacy metrics are not changes', () => {
  const make = (path: string) => ({nodes: [
    {...node('eval','validation_dataset',{kind:'literal',value:path}),id:'audio',title:'音频评测'},
    {...node('eval','validation_dataset',{kind:'literal',value:'/images.jsonl'}),id:'image',title:'图片评测'},
  ], edges: []});
  const original = {dashboard_ids:{image:'first'},dashboard_metrics:null} as ReleaseVersion;
  const next = {dashboard_ids:{image:'second'},dashboard_metrics:[{label:'识别率',key:'accuracy'}]} as ReleaseVersion;
  const changes = planDifferences(make('/v1.jsonl'), make('/v2.jsonl'), original, next);
  assert.deepEqual(changes.map(row => row.label),['Eval · 音频评测 · 评测集','Eval · 图片评测 看板']);
  assert.equal(changes[1].after,'看板已更新');
  assert.ok(!JSON.stringify(changes).includes('second'));
});
