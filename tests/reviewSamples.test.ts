import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

test('sample preview starts with the first score, original reasons and no verdict controls', async () => {
  const server = await createServer({
    server:{middlewareMode:true,ws:false}, optimizeDeps:{noDiscovery:true,include:[]}, appType:'custom',
  });
  try {
    const {ReviewSamples, ReviewEvidence} = await server.ssrLoadModule('/src/components/ReviewSamples.tsx');
    const first = {
      id:'case-a', prompt:'核对判分', options:[], overall_score:0, previous_score:0.6,
      evidence:{path:'public_data/case.html',sha256:'hash'},
      review_fields:[{id:'label', label:'类型', machine_level:'未识别', previous_level:'部分正确',
        levels:['未识别','部分正确'], reason:'0/35 分，漏检了参考区域'}],
    };
    const second = {...first, id:'case-b', overall_score:0.35, previous_score:0};
    const questions = [first,second,{id:'action',submit_if_all:'correct'}];
    const preview = renderToStaticMarkup(createElement(ReviewSamples, {
      requestId:'review', questions, readHtml:async()=>({html:''}),
    }));
    assert.match(preview, /样例 1 \/ 2/);
    assert.match(preview, /查看样例 2/);
    assert.match(preview, /推荐得分/);
    assert.match(preview, />0<\/strong> \/ 100/);
    assert.doesNotMatch(preview, /原始分|0\.6 \/ 1/);
    assert.match(preview, /上轮 60 \/ 100/);
    assert.match(preview, /未识别/);
    assert.match(preview, /上轮 部分正确/);
    assert.match(preview, /0\/35 分，漏检了参考区域/);
    assert.match(preview, /正在加载样例证据/);
    assert.doesNotMatch(preview, /public_data|type="submit"|type="radio"|查看样例 3|原始分 0.35/);
    const compact = renderToStaticMarkup(createElement(ReviewEvidence, {requestId:'review',question:second,compact:true}));
    assert.match(compact, />35<\/strong> \/ 100/);
    assert.match(compact, /上轮 0 \/ 100/);
    assert.match(compact, /暂时无法读取/);
    assert.doesNotMatch(compact, /public_data/);
  } finally {
    await server.close();
  }
});
