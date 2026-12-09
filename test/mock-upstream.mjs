/**
 * mock-upstream.mjs —— 独立的假模型上游，供浏览器端联调/验收用。
 *
 * 返回一份结构完全合格的副本 JSON，形状与 OpenAI /chat/completions 一致。
 * 用法：node test/mock-upstream.mjs [port]
 */

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.argv[2] || 18799);
/**
 * 响应前故意延迟多少毫秒。用来模拟"生成很慢"，
 * 从而能验证重启时进行中的请求会不会被掐断。
 */
const DELAY_MS = Number(process.argv[3] || process.env.MOCK_DELAY_MS || 0);

/**
 * 前 N 次返回"结构不合格"的副本（规则只留 1 条），用来验证重试路径。
 * MOCK_BAD_FIRST=1 就表示第一次调用不合格、第二次正常。
 */
const BAD_FIRST = Number(process.env.MOCK_BAD_FIRST || 0);
let requestCount = 0;

/** 规则超量模式：返回 5 条规则（新手上限 4），应该被自动修正救回来 */
const TOO_MANY = process.env.MOCK_TOO_MANY === '1';

/** 按 BAD_FIRST / TOO_MANY 决定这次返回什么结构 */
function pickRecord() {
  requestCount += 1;
  if (TOO_MANY) {
    return { ...MOCK_RECORD, rules: [...MOCK_RECORD.rules, '第五条：不要在门厅回头数自己的脚步。'] };
  }
  if (BAD_FIRST > 0 && requestCount <= BAD_FIRST) {
    return { ...MOCK_RECORD, rules: MOCK_RECORD.rules.slice(0, 1) };
  }
  return MOCK_RECORD;
}

export const MOCK_RECORD = {
  title: '十三分钟的回廊',
  intro:
    '你在午夜被派去钟楼核对值班簿。楼里没有别人，但每一层的钟都停在不同的时刻，' +
    '台阶上留着还没干的鞋印——鞋码和你一样。你手里只有一支笔和一张空白的交接单。',
  place: '钟楼废墟',
  task: '在第一声钟响前把交接单填完并送回门厅',
  mechanism:
    '钟楼每十三分钟把走廊恢复成刚进门时的样子，包括你放下的东西和走过的痕迹。' +
    '只有窗边有月光的楼梯不会重置，因此它也是唯一能判断自己走了多久的参照。',
  rules: [
    '第一次钟响时先翻看值班簿，上面写的日期才是今天的真实日期。',
    '沿着窗边有月光的楼梯往下走，不要走中间那段。',
    '若在台阶上看到与自己相同的鞋印，先在交接单上记下它的位置再继续。',
    '不要在钟室里停留超过一个完整的十三分钟周期。',
  ],
  truth:
    '报时机关是老钟匠留下的，他每天靠它确认晚归的人有没有安全离开。' +
    '十三分钟的重置不是困住人，而是把走错的路退回上一步——代价是你忘掉这段时间做过的事。',
  entities: [
    { name: '值夜人', form: '穿旧制服，帽檐压得很低看不清脸，只在整点出现', behavior: '沿环形楼梯巡视，遇人即停', tell: '影子比身体慢半拍' },
    { name: '刻字者', form: '无实体，只以刻痕出现', behavior: '每过一轮多刻一行，内容互相矛盾', tell: '最新一行笔迹最用力' },
  ],
  keyChoices: [
    { choice: '先核对值班簿，还是先去钟室', consequence: '核对会拿到真实日期；先去钟室会让你多循环一轮。' },
    { choice: '带走黄铜钥匙，还是留在原处', consequence: '带走能多开一次门；留下则报时机关此后不再为你响。' },
  ],
  reward: '一把黄铜钥匙、一张写有真实日期的手绘路线图',
  cost: '离开后你会忘掉这段回廊里的十三分钟，只记得一段很轻的钟声。',
  endings: [
    { title: '准点离场', condition: '在第二次钟响前核对完值班簿并从有月光的楼梯下行', text: '你推开门，街上的路灯刚好亮起。' },
    { title: '多出来的一轮', condition: '在钟室里停留超过一个完整周期', text: '旋律第三次响起时，你又站在门厅，簿子上的日期被改了三次。' },
  ],
};

// 被直接执行时起服务；被 import 时只导出数据
// 用真实路径比较，别用字符串猜，否则从不同工作目录执行会判错
/**
 * v4：「它」的意图请求（system 里有「扮演对手「它」」）。
 * 按视图确定性地给一个合法意图：先取信、再说假话、信任够了就背叛。
 * 台词风格和本地启发式不同，冒烟时一眼能分出是谁在推演。
 */
export function mockAdversaryIntent(view) {
  const acts = view?.legal?.acts || ['wait'];
  const advice = (view?.legal?.adviceOptions || []).map((o) => o.id);
  const label = (id) => (view?.legal?.adviceOptions || []).find((o) => o.id === id)?.label || id;
  const who = view?.you?.disguise || '某人';
  const named = (view?.legal?.tokens || []).includes('{{P.name}}');
  const turn = Number(view?.player?.turn) || 0;
  const bad = ['force', 'bold', 'follow'].find((x) => advice.includes(x)) || advice[0];
  if (acts.includes('betray') && bad) {
    return { act: 'betray', target: bad, truthful: false, line: `${who}把手搭在你肩上，像老朋友那样：「${named ? '{{P.name}}让我来接你。' : ''}别想了，${label(bad)}。」`, why: '它已经信我了' };
  }
  // 它的真话只引导冒险（legal.truthTargets），和本地启发式同一条规则
  const risky = (view?.legal?.truthTargets || []).find((x) => advice.includes(x));
  if (turn <= 2 && risky && acts.includes('whisper')) {
    return { act: 'whisper', target: risky, truthful: true, line: `${who}用指节敲了敲墙：「这面墙是空的。${label(risky)}，别等。」`, why: '用真话换信任' };
  }
  if (turn % 3 === 0 && acts.includes('stalk')) return { act: 'stalk', why: '它没看见我' };
  if (acts.includes('whisper') && bad) {
    return { act: 'whisper', target: bad, truthful: false, line: `${who}没回头：「${named && turn >= 4 ? '{{P.name}}也走过这条路。' : '我在这儿待了很多年。'}${label(bad)}，别停。」`, why: '半真半假' };
  }
  const target = (view?.legal?.trapTargets || [])[0];
  return target && acts.includes('trap') ? { act: 'trap', target, why: '你总是这么做' } : { act: 'wait', why: '等' };
}

const invokedDirectly =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (invokedDirectly) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      if (!req.url.includes('/chat/completions')) {
        res.writeHead(404).end('not found');
        return;
      }

      let wantsStream = false;
      let parsedBody = null;
      try {
        parsedBody = JSON.parse(body);
        wantsStream = Boolean(parsedBody.stream);
      } catch {
        wantsStream = false;
      }

      const sys = String(parsedBody?.messages?.[0]?.content || '');
      if (sys.includes('扮演对手「它」')) {
        const userText = String(parsedBody.messages[1]?.content || '');
        let view = null;
        try {
          view = JSON.parse(userText.slice(userText.indexOf('<state>') + 7, userText.indexOf('</state>')));
        } catch {
          view = null;
        }
        const out = Buffer.from(JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockAdversaryIntent(view)) }, finish_reason: 'stop' }] }), 'utf8');
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': out.length });
        res.end(out);
        return;
      }

      // 流式：先吐几段思考，再吐正文，最后 [DONE]。
      // 形状照抄上游真实 SSE，前端和服务端的解析器都靠它回归。
      if (wantsStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const send = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
        const chunk = (delta, finish = null) =>
          send({ choices: [{ index: 0, delta, finish_reason: finish }], usage: null });

        const reasoningBits = ['正在', '构思', '副本', '结构…'];
        const chosen = pickRecord();
  const contentText = JSON.stringify(chosen);
        const contentBits = contentText.match(/[\s\S]{1,60}/g) || [contentText];

        const finish = () => {
          send({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 900, reasoning_tokens: 640 } });
          res.write('data: [DONE]\n\n');
          res.end();
        };

        (async () => {
          chunk({ role: 'assistant', content: '', reasoning_content: null });
          for (const bit of reasoningBits) {
            if (DELAY_MS > 0) await new Promise((r) => setTimeout(r, Math.min(120, DELAY_MS)));
            chunk({ reasoning_content: bit });
          }
          for (const bit of contentBits) {
            if (DELAY_MS > 0) await new Promise((r) => setTimeout(r, Math.min(40, DELAY_MS)));
            chunk({ content: bit });
          }
          chunk({}, 'stop');
          finish();
        })();
        return;
      }

      const buf = Buffer.from(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(pickRecord()) }, finish_reason: 'stop' }] }),
        'utf8'
      );
      const reply = () => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': buf.length });
        res.end(buf);
      };
      if (DELAY_MS > 0) setTimeout(reply, DELAY_MS);
      else reply();
    });
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`[mock] 假上游监听 127.0.0.1:${PORT}`));
}


