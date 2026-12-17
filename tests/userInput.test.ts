import assert from 'node:assert/strict';
import test from 'node:test';
import { buildUserInputAnswers, reviewSubmission, recommendedUserInputDrafts } from '../src/userInput.ts';

const request = {
  request_id: 'input-1',
  questions: [
    { id: 'format', prompt: '格式', options: [{ id: 'csv', label: 'CSV' }] },
    { id: 'name', prompt: '文件名', options: [] },
  ],
};

test('selects explicitly recommended options across questions without guessing or answering text questions', () => {
  assert.deepEqual(recommendedUserInputDrafts({
    request_id: 'recommendations',
    questions: [
      { id: 'format', prompt: '格式', options: [
        { id: 'csv', label: 'CSV' }, { id: 'pdf', label: 'PDF（推荐）' },
      ] },
      { id: 'scope', prompt: '范围', options: [
        { id: 'summary', label: 'Summary (Recommended)' }, { id: 'full', label: 'Full' },
      ] },
      { id: 'name', prompt: '名称', options: [] },
      { id: 'unmarked', prompt: '没有推荐', options: [{ id: 'first', label: '默认选项' }] },
      { id: 'negative', prompt: '否定推荐', options: [{ id: 'bad', label: '不推荐' }] },
      { id: 'ambiguous', prompt: '多个推荐', options: [
        { id: 'a', label: 'A（推荐）' }, { id: 'b', label: 'B（推荐）' },
      ] },
    ],
  }), {
    format: { kind: 'option', value: 'pdf' },
    scope: { kind: 'option', value: 'summary' },
  });
});

test('requires an explicit answer for every question', () => {
  assert.equal(buildUserInputAnswers(request, {}), null);
  assert.equal(buildUserInputAnswers(request, { format: { kind: 'option', value: 'csv' } }), null);
  assert.equal(buildUserInputAnswers(request, {
    format: { kind: 'option', value: 'csv' }, name: { kind: 'text', value: '  ' },
  }), null);
});

test('submits mixed option and free-text answers without mutually exclusive fields', () => {
  assert.deepEqual(buildUserInputAnswers(request, {
    format: { kind: 'option', value: 'csv' }, name: { kind: 'text', value: ' 中文报表.csv ' },
  }), [{ question_id: 'format', option_id: 'csv' }, { question_id: 'name', text: '中文报表.csv' }]);
});

test('allows custom text on an option question, but rejects an unknown option id', () => {
  assert.deepEqual(buildUserInputAnswers(request, {
    format: { kind: 'text', value: 'parquet' }, name: { kind: 'text', value: 'report' },
  }), [{ question_id: 'format', text: 'parquet' }, { question_id: 'name', text: 'report' }]);
  assert.equal(buildUserInputAnswers(request, {
    format: { kind: 'option', value: 'unknown' }, name: { kind: 'text', value: 'report' },
  }), null);
});

test('a case requires its own verdict and an actionable correction for a rejected score', () => {
  const field = {id: 'diameter', label: '直径', levels: ['0','1'], machine_level: '1', reason: '符号匹配'};
  const options = ['correct', 'incorrect', 'needs_evidence'].map(id => ({id, label: id}));
  const cases = {...request, questions: ['a','b','c','d'].map(id => ({id, prompt: id, options, review_fields: [field]}))};
  const drafts = Object.fromEntries(cases.questions.map(({id}) => [id, {kind: 'option', value: 'correct'}]));
  drafts.b = {kind: 'option', value: 'incorrect'};
  assert.equal(buildUserInputAnswers(cases, drafts), null);
  const correction = {field_id: 'diameter', expected_level: '0', feedback: '图纸有 Ø，预测遗漏'};
  drafts.b.corrections = [{...correction, expected_level:''}];
  assert.equal(buildUserInputAnswers(cases, drafts), null);
  drafts.b.corrections = [correction];
  drafts.d.value = 'needs_evidence';
  assert.deepEqual(buildUserInputAnswers(cases, drafts)?.[1], {question_id: 'b', option_id: 'incorrect', corrections: [correction]});
  assert.equal(buildUserInputAnswers(cases, drafts)?.[3].option_id, 'needs_evidence');
  assert.deepEqual(recommendedUserInputDrafts(cases), {});
});

const review = {
  request_id: 'calibration',
  questions: [
    ...['a','b'].map(id => ({
      id, prompt: '核对本次判分',
      options: ['correct', 'needs_evidence'].map(id => ({id, label: id})),
      review_fields: [{id: 'quality', label: '质量', levels: ['0','1'], machine_level: '0', reason: '不满足条件'}],
      overall_score: 0,
    })),
    {id: 'action', prompt: '冻结本版？', submit_if_all: 'correct',
      options: [{id:'approve', label:'确认并冻结此版 Reward'}, {id:'revise', label:'提交反馈'}]},
  ],
};

test('standards can be revised with one text answer without inventing sample verdicts', () => {
  const saved = {a: {kind:'option', value:'correct'}} as const;
  assert.equal(reviewSubmission(review, saved).answers, null);
  assert.equal(reviewSubmission(review, {action:{kind:'text', value:'  '}}).answers, null);
  const feedback = reviewSubmission(review, {...saved, action: {kind:'text', value:'  提高漏检的扣分  '}});
  assert.deepEqual(feedback.answers, [{question_id:'action', text:'提高漏检的扣分'}]);
  assert.equal(feedback.label, '提交修改意见');
  assert.deepEqual(reviewSubmission(request, {}).questions, request.questions);
});

test('review verdicts never authorize freezing without a separate final confirmation', () => {
  const correct = {kind:'option', value:'correct'} as const;
  const all = {a: correct, b: correct};
  assert.equal(reviewSubmission(review, all).answers, null);
  assert.equal(reviewSubmission(review, all, 'cases').canFreeze, true);
  assert.equal(reviewSubmission(review, all, 'cases').answers, null);
  assert.equal(reviewSubmission(review, {a: correct}, 'freeze').answers, null);
  const final = reviewSubmission(review, all, 'freeze');
  assert.equal(final.label, '确认并冻结此版 Reward');
  assert.deepEqual(final.answers, [
    {question_id:'a',option_id:'correct'}, {question_id:'b',option_id:'correct'},
    {question_id:'action',option_id:'approve'},
  ]);
  const rejected = {...all, b: {kind:'option', value:'needs_evidence'}} as const;
  for (const step of ['cases','freeze'] as const) {
    const feedback = reviewSubmission(review, rejected, step);
    assert.equal(feedback.canFreeze, false);
    assert.deepEqual(feedback.answers?.at(-1), {question_id:'action', option_id:'revise'});
  }
});

test('initial review shows criteria, sample score distribution and feedback before case choices', async () => {
  const {createElement} = await import('react');
  const {renderToStaticMarkup} = await import('react-dom/server');
  const {createServer} = await import('vite');
  const server = await createServer({server:{middlewareMode:true, ws:false}, optimizeDeps:{noDiscovery:true, include:[]}, appType:'custom'});
  try {
    const {UserInputCard} = await server.ssrLoadModule('/src/components/UserInputCard.tsx');
    const presentation = {content:[{type:'text', text:'### 评分标准\n\n漏检扣分，权重 0.6'}]};
    const render = (score: number) => renderToStaticMarkup(createElement(UserInputCard, {
      request: {...review, presentation, questions:review.questions.map(q => q.id === 'a' ? {...q,overall_score:score} : q)},
      onRespond:async()=>{},
    }));
    const initial = render(0);
    assert.match(initial, /漏检扣分，权重 0.6/);
    assert.match(initial, /得分分布 · 2 条/);
    assert.match(initial, /得分都相同/);
    assert.match(initial, /修改评分标准/);
    assert.match(initial, /逐条复核打分/);
    assert.match(initial, /推荐得分/);
    assert.doesNotMatch(initial, /认可标准，开始复核/);
    const summary = renderToStaticMarkup(createElement(UserInputCard, {
      request: {...review, presentation: {
        content: [{type:'text', text:'Original prompt'}],
        rubric_preview: {
          expected_output:'识别所有缺陷', rationale:'容许轻微偏差', aggregation:'逐项相加',
          items: [
            {id:'a', label:'缺陷检出（满分 35）', criterion:'发现目标',weight:35,hard_constraint:false},
            {id:'b', label:'其余能力（满分 13）', criterion:'仔细判断',weight:65,hard_constraint:false},
            {id:'c', criterion:'合规格式',weight:1,hard_constraint:true},
          ],
        },
      }},
      onRespond:async()=>{},
    }));
    assert.match(summary, /查看样例与分项打分.*识别所有缺陷.*缺陷检出.*发现目标.*35%.*其余能力（满分 13）.*65%.*必需条件/s);
    assert.doesNotMatch(summary, /缺陷检出（满分 35）/);
    assert.match(summary, /type="button"[^>]*>修改评分标准/);
    assert.ok(summary.indexOf('推荐得分') < summary.indexOf('Original prompt'));
    assert.match(summary, /评分维度与建议权重/);
    assert.match(summary, /容许轻微偏差/);
    assert.doesNotMatch(summary, /确认并冻结此版|type="radio"/);
    assert.doesNotMatch(initial, /核对本次判分|确认并冻结此版|type="radio"/);
    assert.doesNotMatch(render(0.6), /得分都相同/);
  } finally {await server.close();}
});
