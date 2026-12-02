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
  drafts.b.corrections = [correction];
  drafts.d.value = 'needs_evidence';
  assert.deepEqual(buildUserInputAnswers(cases, drafts)?.[1], {question_id: 'b', option_id: 'incorrect', corrections: [correction]});
  assert.equal(buildUserInputAnswers(cases, drafts)?.[3].option_id, 'needs_evidence');
  assert.deepEqual(recommendedUserInputDrafts(cases), {});
});

test('one submission conveys feedback or explicit final approval according to all verdicts', () => {
  const action = {id:'action', prompt:'confirm', submit_if_all:'correct',
    options:[{id:'approve',label:'确认并冻结此版 Reward'}, {id:'revise',label:'提交反馈'}]};
  const row = {id:'a',prompt:'a',options:['correct','needs_evidence'].map(id=>({id,label:id}))};
  const req = {...request,questions:[row,action]};
  assert.equal(reviewSubmission(req, {}).answers,null);
  const feedback = reviewSubmission(req, {a:{kind:'option',value:'needs_evidence'}});
  assert.equal(feedback.showSummary,false);
  assert.deepEqual(feedback.answers?.at(-1),{question_id:'action',option_id:'revise'});
  const final = reviewSubmission(req, {a:{kind:'option',value:'correct'}});
  assert.equal(final.showSummary,true);
  assert.equal(final.label,'确认并冻结此版 Reward');
  assert.deepEqual(final.answers?.at(-1),{question_id:'action',option_id:'approve'});
});
