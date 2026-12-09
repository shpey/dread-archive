/**
 * cases-edit.mjs —— 编辑已生成副本。
 *
 * 编辑是"已有内容被改写"，风险在放过坏内容和改到别人头上，所以重点验：
 *   1. 白名单之外的字段（place/dimension…）一律忽略
 *   2. 改完仍要过校验：规则条数、字数不合规要拒
 *   3. 编号、封面、来源不会被编辑改掉
 *   4. 别人改不了（404），游客能改自己的
 *   5. 编辑后列表接口能读到新内容
 *
 * 跑法：node test/cases-edit.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 18911;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = mkdtempSync(join(tmpdir(), 'dread-edit-'));

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(label, fn, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(150);
  }
  throw new Error(`等待超时：${label}（${String(last).slice(0, 120)}）`);
}

const app = spawn(process.execPath, [join('server', 'server.mjs')], {
  stdio: 'inherit',
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DATA_DIR, LLM_BASE_URL: '', LLM_KEY: '', IMAGE_BASE_URL: '', IMAGE_KEY: '', DAILY_CAP: '100', RATE_PER_IP: '100' },
});
await waitFor('应用就绪', async () => (await fetch(`${BASE}/api/health`)).ok, 20000);

function client() {
  let cookie = '';
  return async (path, { method = 'GET', body = null } = {}) => {
    const init = { method, headers: { Accept: 'application/json' } };
    if (cookie) init.headers.Cookie = cookie;
    if (body !== null) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${path}`, init);
    const set = res.headers.get('set-cookie');
    if (set) {
      const first = set.split(';')[0];
      cookie = first.endsWith('=') ? '' : first;
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json, headers: res.headers };
  };
}

const record = {
  title: '原始标题的副本',
  intro: '这段简介会在编辑里被改掉，用来验证内容确实写回了库。钟楼的走廊每隔十三分钟就会恢复原样，只有被月光照到的那段楼梯例外，这一点会写进简介里。',
  place: '钟楼废墟',
  dimension: '现实层',
  difficulty: '微恐',
  fear: '时间与因果',
  task: '寻找遗失的钥匙',
  mechanism: '钟楼每十三分钟重置一次走廊布局，墙上的日历跟着回退一天。唯一不变的是被月光照到的那段楼梯，它始终通向下层；其余入口会把人送回上一轮。',
  rules: ['第一声钟响时先看值班簿', '沿有月光的楼梯下行', '不要走进亮着灯的钟室'],
  truth: '报时机关是老钟匠留下的，他每天靠它确认晚归的人有没有安全离开。十三分钟的重置并不是困住人，而是把走错的路退回上一步，代价是你会忘掉这段时间走过的路线。',
  entities: [
    { name: '值夜人', form: '穿旧制服，帽檐压得很低看不清脸', behavior: '沿环形楼梯巡视', tell: '影子比身体慢半拍' },
    { name: '刻字者', form: '无实体，只以刻痕出现', behavior: '每轮多刻一行', tell: '最新一行笔迹最用力' },
  ],
  keyChoices: [
    { choice: '先看值班簿还是先去钟室', consequence: '先看簿子能拿到真实日期' },
    { choice: '钟响时留在原地还是继续下楼', consequence: '原地会重置这一层，下楼能推进但会消耗一次机会' },
  ],
  endings: [
    { title: '准点离场', condition: '第二次钟响前下楼', text: '你推开门，路灯刚好亮起。' },
    { title: '成为管理员', condition: '走进亮灯的钟室', text: '你发现自己开始记录别人的名字。' },
  ],
  reward: '黄铜钥匙',
  cost: '忘掉这十三分钟',
  type: '恐怖探索',
  size: '中型副本',
  style: '中式恐怖',
  image: '/assets/covers/clocktower.webp',
  label: '中型副本 · 新手·微恐 · 中式恐怖',
  id: 'CASE-001',
  source: 'model',
  generatedAt: '2026-12-05T00:00:00.000Z',
};

const owner = client();
const other = client();
const guest = client();
let caseKey = '';

console.log('== 准备 ==');
{
  await owner('/api/auth/register', { method: 'POST', body: { username: 'editowner', password: 'owner-pass-1' } });
  const created = await owner('/api/cases', { method: 'POST', body: { record } });
  caseKey = created.json?.caseKey || '';
  check('保存副本成功', Boolean(caseKey));
}

console.log('== 正常编辑 ==');
{
  const res = await owner(`/api/cases/${caseKey}`, {
    method: 'PATCH',
    body: {
      title: '改过标题的副本',
      intro: '这是改完之后的简介，应该被写进数据库里。你在钟楼废墟里醒来，手里攥着一张写着自己名字的值班表，墙上的日历永远停在同一天。',
    },
  });
  check('编辑成功', res.json?.ok === true, JSON.stringify(res.json).slice(0, 140));
  check('标题已更新', res.json?.record?.title === '改过标题的副本', res.json?.record?.title);

  const list = await owner('/api/cases');
  const saved = (list.json?.cases || []).find((c) => c.caseKey === caseKey);
  check('列表里读到新标题', saved?.title === '改过标题的副本', saved?.title);
  check('列表里读到新简介', /改完之后的简介/.test(saved?.intro || ''), saved?.intro);
  check('记录了编辑时间', Boolean(saved?.editedAt), String(saved?.editedAt));
}

console.log('== 不许改的字段被忽略 ==');
{
  const res = await owner(`/api/cases/${caseKey}`, {
    method: 'PATCH',
    body: { title: '再改一次', place: '废弃医院', dimension: '梦境层', image: '/assets/covers/hospital.png', caseKey: 'hacked' },
  });
  check('编辑仍然成功', res.json?.ok === true);
  check('地点没被改掉', res.json?.record?.place === '钟楼废墟', res.json?.record?.place);
  check('维度没被改掉', res.json?.record?.dimension === '现实层', res.json?.record?.dimension);
  check('封面没被改掉', res.json?.record?.image === record.image, res.json?.record?.image);
  check('编号保持原样', res.json?.record?.id === record.id, res.json?.record?.id);
  check('来源标记保持 model', res.json?.record?.source === 'model', res.json?.record?.source);
}

console.log('== 校验照旧拦坏内容 ==');
{
  const tooFewRules = await owner(`/api/cases/${caseKey}`, { method: 'PATCH', body: { rules: ['只有一条规则'] } });
  check('规则太少被拒', tooFewRules.status === 400 && tooFewRules.json?.kind === 'malformed', JSON.stringify(tooFewRules.json).slice(0, 140));

  // 标题只有下限没有上限，所以用"机制过短"来验字数拦截
  const shortMechanism = await owner(`/api/cases/${caseKey}`, { method: 'PATCH', body: { mechanism: '太短的机制说明' } });
  check('机制过短被拒', shortMechanism.status === 400, JSON.stringify(shortMechanism.json).slice(0, 140));

  const shortIntro = await owner(`/api/cases/${caseKey}`, { method: 'PATCH', body: { intro: '太短' } });
  check('简介过短被拒', shortIntro.status === 400, JSON.stringify(shortIntro.json).slice(0, 140));

  const empty = await owner(`/api/cases/${caseKey}`, { method: 'PATCH', body: {} });
  check('空编辑被拒', empty.status === 400, String(empty.status));

  const stillOk = await owner('/api/cases');
  const saved = (stillOk.json?.cases || []).find((c) => c.caseKey === caseKey);
  check('被拒的编辑没有写库', saved?.title === '再改一次', saved?.title);
}

console.log('== 越权 ==');
{
  await other('/api/auth/register', { method: 'POST', body: { username: 'editother', password: 'other-pass-1' } });
  const stolen = await other(`/api/cases/${caseKey}`, { method: 'PATCH', body: { title: '被人改掉的标题' } });
  check('别人改不了 -> 404', stolen.status === 404, String(stolen.status));

  const ghost = await guest(`/api/cases/not-exist`, { method: 'PATCH', body: { title: '游客乱改' } });
  check('不存在的副本 -> 404', ghost.status === 404, String(ghost.status));

  const guestNew = await guest('/api/cases', { method: 'POST', body: { record } });
  const guestKey = guestNew.json?.caseKey;
  const guestEdit = await guest(`/api/cases/${guestKey}`, { method: 'PATCH', body: { title: '游客自己的副本' } });
  check('游客能编辑自己的副本', guestEdit.json?.ok === true, JSON.stringify(guestEdit.json).slice(0, 120));
}

console.log('== 系列链 ==');
{
  // 复用同一个 owner 客户端建一条 3 部曲
  const makeCase = async (title, parentKey = null) => {
    const body = { record: { ...record, title } };
    if (parentKey) body.parentKey = parentKey;
    return owner('/api/cases', { method: 'POST', body });
  };

  const root = await makeCase('系列第一部');
  const second = await makeCase('系列第二部', root.json.caseKey);
  const third = await makeCase('系列第三部', second.json.caseKey);

  const res = await owner(`/api/cases/${third.json.caseKey}/series`);
  check('系列接口可用', res.json?.ok === true, JSON.stringify(res.json).slice(0, 100));
  const chain = res.json?.series || [];
  check('查出整条链', chain.length === 3, String(chain.length));
  check('按顺序排列', chain.map((c) => c.title).join('|') === '系列第一部|系列第二部|系列第三部', chain.map((c) => c.title).join('|'));
  check('中间节点也返回全链', (await owner(`/api/cases/${second.json.caseKey}/series`)).json?.series?.length === 3);

  // 越权：别人查不到
  const otherSeries = await other(`/api/cases/${third.json.caseKey}/series`);
  check('别人查不到这条系列', (otherSeries.json?.series || []).length === 0, JSON.stringify(otherSeries.json?.series));

  // 父副本不属于自己时不该挂上
  const foreign = await other('/api/cases', { method: 'POST', body: { record: { ...record, title: '别人的副本' } } });
  const sneaky = await makeCase('偷偷挂载', foreign.json.caseKey);
  check('不接受别人的父副本', sneaky.json?.parentKey === null, JSON.stringify(sneaky.json));
}
  // 系列改名
  {
    const root = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '改名首部' } } });
    const child = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '改名次部' }, parentKey: root.json.caseKey } });

    const renamed = await owner(`/api/cases/${child.json.caseKey}/series`, { method: 'PATCH', body: { name: '钟楼三部曲' } });
    check('能改系列名', renamed.json?.ok === true && renamed.json?.name === '钟楼三部曲', JSON.stringify(renamed.json));
    check('名字写在根上', renamed.json?.rootKey === root.json.caseKey, JSON.stringify(renamed.json));

    const after = await owner(`/api/cases/${child.json.caseKey}/series`);
    check('链上每部都带新名字', (after.json?.series || []).every((x) => x.seriesName === '钟楼三部曲'), JSON.stringify((after.json?.series || []).map((x) => x.seriesName)));

    const summary = await owner('/api/plays/summary');
    const hit = (summary.json?.series || []).find((s) => s.rootKey === root.json.caseKey);
    check('战绩册用新名字', hit?.name === '钟楼三部曲', JSON.stringify(hit?.name));

    const cleared = await owner(`/api/cases/${child.json.caseKey}/series`, { method: 'PATCH', body: { name: '  ' } });
    check('清空名字回落到首部标题', cleared.json?.name === null, JSON.stringify(cleared.json));
    const back = await owner('/api/plays/summary');
    const hit2 = (back.json?.series || []).find((s) => s.rootKey === root.json.caseKey);
    check('回落后的展示名是首部标题', hit2?.name === '改名首部', JSON.stringify(hit2?.name));

    // 越权：别人改不了
    const otherTry = await other(`/api/cases/${child.json.caseKey}/series`, { method: 'PATCH', body: { name: '偷改' } });
    check('别人改不了系列名', otherTry.status === 404, String(otherTry.status));
  }
  // 系列导出：full=1 要带完整记录，默认不带
  {
    const root = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '导出首部' } } });
    const child = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '导出次部' }, parentKey: root.json.caseKey } });
    const slim = await owner(`/api/cases/${child.json.caseKey}/series`);
    const full = await owner(`/api/cases/${child.json.caseKey}/series?full=1`);
    check('默认不返回完整记录', (slim.json?.series || []).every((x) => x.record === undefined), '泄露了 record');
    check('full=1 带完整记录', (full.json?.series || []).every((x) => x.record && x.record.title), JSON.stringify((full.json?.series || []).map((x) => Boolean(x.record))));
    check('导出记录内容完整', (full.json?.series || [])[0]?.record?.rules?.length > 0, '规则缺失');
    check('导出按顺序', (full.json?.series || []).map((x) => x.title).join('>') === '导出首部>导出次部', (full.json?.series || []).map((x) => x.title).join('>'));
  }
  // 账号总览
  {
    const res = await owner('/api/account/summary');
    check('总览接口可用', res.json?.ok === true, JSON.stringify(res.json).slice(0, 90));
    const o = res.json?.overview || {};
    check('总览有副本数', typeof o.cases === 'number' && o.cases >= 1, String(o.cases));
    check('总览有试玩数', typeof o.plays === 'number', String(o.plays));
    check('总览有结局数', typeof o.endings === 'number', String(o.endings));
    check('总览有配图数', typeof o.images === 'number', String(o.images));
    check('总览有系列数', typeof o.series === 'number', String(o.series));

    // 游客/别人看不到我的数字
    const otherView = await other('/api/account/summary');
    check('别人有独立总览', (otherView.json?.overview?.cases || 0) !== o.cases || otherView.json?.overview?.cases === 0, JSON.stringify(otherView.json?.overview));
  }
  // 导出全部数据 + 注销账号
  {
    const ex = await owner('/api/account/export');
    check('导出接口可用', ex.status === 200, String(ex.status));
    check('导出是附件下载', /attachment/.test(ex.headers?.get?.('content-disposition') || ''), '无 Content-Disposition');

    // 用一个一次性账号做注销：不能拿主测试账号试，删了就没了
    const tmp = client();
    const uname = 'del' + (Date.now() % 100000);
    await tmp('/api/auth/register', { method: 'POST', body: { username: uname, password: 'del-pass-123' } });
    const created = await tmp('/api/cases', { method: 'POST', body: { record } });
    check('临时账号建了副本', created.json?.ok === true, JSON.stringify(created.json));

    const wrongName = await tmp('/api/account', { method: 'DELETE', body: { confirm: 'nope', password: 'del-pass-123' } });
    check('用户名不对不删', wrongName.status === 400 && wrongName.json?.kind === 'confirm-mismatch', JSON.stringify(wrongName.json));

    const wrongPw = await tmp('/api/account', { method: 'DELETE', body: { confirm: uname, password: 'wrong-pass' } });
    check('密码不对不删', wrongPw.status === 400 && wrongPw.json?.kind === 'bad-password', JSON.stringify(wrongPw.json));

    const stillThere = await tmp('/api/account/export');
    check('两次失败后账号还在', stillThere.status === 200 && stillThere.json?.counts?.cases === 1, JSON.stringify(stillThere.json?.counts));

    const ok = await tmp('/api/account', { method: 'DELETE', body: { confirm: uname, password: 'del-pass-123' } });
    check('确认后能注销', ok.status === 200 && ok.json?.ok === true, JSON.stringify(ok.json));

    const relogin = await tmp('/api/auth/login', { method: 'POST', body: { username: uname, password: 'del-pass-123' } });
    check('注销后登不上', relogin.status === 401 || relogin.json?.ok === false, JSON.stringify(relogin.json));
  }
  // 删除系列中间那部：后面的续作要自动接到上一层，系列不能散
  {
    const a = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '断链首部' } } });
    const b = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '断链中部' }, parentKey: a.json.caseKey } });
    const c = await owner('/api/cases', { method: 'POST', body: { record: { ...record, title: '断链尾部' }, parentKey: b.json.caseKey } });

    const del = await owner(`/api/cases/${b.json.caseKey}`, { method: 'DELETE' });
    check('删除返回带文件数', del.json?.ok === true && typeof del.json?.removedFiles === 'number', JSON.stringify(del.json));

    const chain = await owner(`/api/cases/${c.json.caseKey}/series`);
    const titles = (chain.json?.series || []).map((x) => x.title).join('>');
    check('删中间后系列不断链', titles === '断链首部>断链尾部', titles);
    const summary = await owner('/api/plays/summary');
    const hit = (summary.json?.series || []).find((s) => s.rootKey === a.json.caseKey);
    check('删中间后仍是系列', hit?.count === 2, JSON.stringify(hit?.count));
  }
  // 导出 → 导入往返：新账号应拿到同样的副本数与系列结构
  {
    const src = client();
    const dst = client();
    await src('/api/auth/register', { method: 'POST', body: { username: 'src' + (Date.now() % 100000), password: 'src-pass-123' } });
    const a = await src('/api/cases', { method: 'POST', body: { record: { ...record, title: '往返首部' } } });
    await src('/api/cases', { method: 'POST', body: { record: { ...record, title: '往返次部' }, parentKey: a.json.caseKey } });

    const dump = await src('/api/account/export');
    check('导出含格式标记', dump.json?.format === 'dread-archive/v1', String(dump.json?.format));
    check('导出对局字段是 camelCase', Array.isArray(dump.json?.plays), 'plays 不是数组');

    await dst('/api/auth/register', { method: 'POST', body: { username: 'dst' + (Date.now() % 100000), password: 'dst-pass-123' } });
    const imp = await dst('/api/account/import', { method: 'POST', body: dump.json });
    check('导入成功', imp.json?.ok === true && imp.json.casesImported === 2, JSON.stringify(imp.json));

    const summary = await dst('/api/account/summary');
    check('导入后副本数一致', summary.json?.overview?.cases === 2, String(summary.json?.overview?.cases));
    check('导入后系列结构保留', summary.json?.overview?.series === 1, String(summary.json?.overview?.series));

    const badFormat = await dst('/api/account/import', { method: 'POST', body: { format: 'other/v1', cases: [] } });
    check('不认识的格式被拒', badFormat.status === 400 && badFormat.json?.kind === 'badformat', JSON.stringify(badFormat.json));

    const junk = await dst('/api/account/import', { method: 'POST', body: { format: 'dread-archive/v1', cases: [{ record: { nope: 1 } }, { record: { title: '好的' } }] } });
    check('坏条目跳过好条目保留', junk.json?.casesImported === 1 && junk.json?.skipped === 1, JSON.stringify(junk.json));
  }
  // 重复导入同一份备份：不该越导越多
  {
    const src = client();
    const dst = client();
    await src('/api/auth/register', { method: 'POST', body: { username: 'dup' + (Date.now() % 100000), password: 'dup-pass-123' } });
    const a = await src('/api/cases', { method: 'POST', body: { record: { ...record, title: '去重首部', id: 'CASE-D1' } } });
    await src('/api/cases', { method: 'POST', body: { record: { ...record, title: '去重次部', id: 'CASE-D2' }, parentKey: a.json.caseKey } });
    const dump = await src('/api/account/export');

    await dst('/api/auth/register', { method: 'POST', body: { username: 'dup2' + (Date.now() % 100000), password: 'dup-pass-123' } });
    const first = await dst('/api/account/import', { method: 'POST', body: dump.json });
    check('首次导入全新建', first.json?.casesImported === 2 && first.json?.duplicates === 0, JSON.stringify(first.json));

    const second = await dst('/api/account/import', { method: 'POST', body: dump.json });
    check('重复导入全部跳过', second.json?.casesImported === 0 && second.json?.duplicates === 2, JSON.stringify(second.json));

    const summary = await dst('/api/account/summary');
    check('重复导入后副本数不翻倍', summary.json?.overview?.cases === 2, String(summary.json?.overview?.cases));
    check('重复导入后系列数不变', summary.json?.overview?.series === 1, String(summary.json?.overview?.series));
  }
  // 编号撞车 / 缺编号的导入：都要作为独立的副本进来，不能被已有的同编号副本「吃掉」
  {
    const u = client();
    await u('/api/auth/register', { method: 'POST', body: { username: 'idc' + (Date.now() % 100000), password: 'idc-pass-123' } });
    const orig = await u('/api/cases', { method: 'POST', body: { record: { ...record, title: '撞号原件', id: 'CASE-777' } } });
    const imp = await u('/api/account/import', {
      method: 'POST',
      body: {
        format: 'dread-archive/v1',
        cases: [
          { record: { ...record, title: '撞号改过标题的备份', id: 'CASE-777' } },
          { record: { ...record, title: '没有编号的副本', id: undefined } },
        ],
      },
    });
    check('同编号不同标题照常导入', imp.json?.casesImported === 2 && imp.json?.duplicates === 0, JSON.stringify(imp.json));
    const list = await u('/api/cases');
    const cases = list.json?.cases || [];
    const same = cases.filter((c) => c.id === 'CASE-777');
    check('两份 CASE-777 各有独立 caseKey', same.length === 2 && new Set(same.map((c) => c.caseKey)).size === 2, JSON.stringify(same.map((c) => [c.title, c.caseKey])));
    check('原件没被覆盖', same.some((c) => c.caseKey === orig.json?.caseKey && c.title === '撞号原件'));
    const noId = cases.find((c) => c.title === '没有编号的副本');
    check('缺编号的导入会补一个 CASE-XXX', /^CASE-\d{3}$/.test(noId?.id || ''), String(noId?.id));
  }
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);

app.kill();
await sleep(400);
try {
  rmSync(DATA_DIR, { recursive: true, force: true });
} catch {
  /* ignore */
}
process.exitCode = fail === 0 ? 0 : 1;











