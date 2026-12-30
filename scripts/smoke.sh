#!/usr/bin/env bash
# 离线冒烟：用 fixtures/catalog 里的目录跑 build → layout --check → check → result，不调真 buildify。
# 缓存用例用 fixtures/fake-buildify.mjs 记调用次数；缓存目录指到临时目录，不动用户的缓存。
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
FIX="$HERE/fixtures"
OUT="$(mktemp -d)"
WORKER_PID=""
trap '[ -n "$WORKER_PID" ] && kill "$WORKER_PID" 2>/dev/null; rm -rf "$OUT"' EXIT
export BUILDIFY_CATALOG_DIR="$OUT/cache"
failures=0

expect() {
  local want="$1" name="$2"
  shift 2
  "$@" >"$OUT/last.log" 2>&1
  local got=$?
  if [ "$got" -eq "$want" ]; then
    echo "ok   $name"
  else
    echo "FAIL ${name}（退出码 ${got}，期望 ${want}）"
    sed 's/^/     /' "$OUT/last.log"
    failures=$((failures + 1))
  fi
}

expect 0 "build 生成画布" node "$HERE/build.mjs" "$FIX/spec.json" -o "$OUT/flow.json" --dir "$FIX/catalog"
if grep -q "^WARNING" "$OUT/last.log"; then
  echo "FAIL build 不应有 WARNING"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
expect 0 "layout --check 已是自动排版" node "$HERE/layout.mjs" "$OUT/flow.json" --check
expect 0 "check 对照目录" node "$HERE/check.mjs" "$OUT/flow.json" --catalog-dir "$FIX/catalog"
expect 1 "build 拦下错参数和错出口" node "$HERE/build.mjs" "$FIX/bad-spec.json" -o "$OUT/bad.json" --dir "$FIX/catalog"
expect 0 "catalog show 读缓存" node "$HERE/catalog.mjs" show -b buildify/core -n HttpRequestNode --dir "$FIX/catalog"

node - "$OUT/flow.json" <<'EOF' >"$OUT/assert.log" 2>&1
const flow = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'))
const fail = message => { console.error(message); process.exit(1) }
const exec = flow.nodes.filter(node => node.type === 'default')
if (exec.length !== 8) fail(`执行节点应为 8 个，现在 ${exec.length}`)
if (!exec.every(node => /^n-[A-Za-z0-9]{8}$/.test(node.id))) fail('节点 id 不是 n- + 8 位')
if (!flow.edges.every(edge => edge.id === `${edge.source}_${edge.target}`)) fail('边 id 不是 {source}_{target}')
if (!flow.edges.every(edge => edge.data.relations.every(rel => rel.name && rel.label))) fail('出口缺 name / label')
const group = flow.nodes.find(node => node.type === 'group')
if (!group?.style?.width) fail('分组框没有排版尺寸')
const params = group.data.parameters
const groupKeys = ['groupLabel', 'groupColor', 'groupBorderColor', 'groupTextColor']
if (JSON.stringify(Object.keys(params)) !== JSON.stringify(groupKeys)) fail(`分组 parameters 键应为 ${groupKeys.join(', ')}，现在是 ${Object.keys(params).join(', ')}`)
if (params.groupColor !== '#2f8a9a') fail('第一个分组应为海青')
if (params.groupBorderColor !== params.groupColor || params.groupTextColor !== params.groupColor) fail('背景、边框和名称色应一致')
for (const key of ['groupOpacity', 'groupBorderStyle', 'groupBorderWidth', 'groupLabelBorderColor', 'groupRadius']) {
  if (key in params) fail(`分组不应写入默认样式字段 ${key}`)
}
if (exec.filter(node => node.parentNode === group.id).length !== 6) fail('分组里应有 6 个节点')
const send = exec.find(node => node.data.summary === '发送日报')
if (send.data.credentials?.credentialsId?.name !== 'test-prod' || send.data.parameters.credentialsId?.name !== 'test-prod') fail('凭证没同时写进 credentials 和 parameters')
if ('triggerSeconds' in exec.find(node => node.data.name === 'SchedulerNode').data.parameters) fail('默认值带进了表单外的键')
const hook = exec.find(node => node.data.name === 'WebhookTriggerNode')
if (hook.data.isTrigger !== true || hook.data.icon !== 'webhook.svg') fail('触发器的 isTrigger / icon 没从目录补齐')
if (!(hook.position.x > group.position.x)) fail('第二段应排在第一段右侧')
if (flow.direction !== 'TB' || JSON.stringify(flow.errors) !== '{}') fail('顶层 direction / errors 不对')
EOF
if [ $? -eq 0 ]; then echo "ok   画布内容断言"; else echo "FAIL 画布内容断言"; sed 's/^/     /' "$OUT/assert.log"; failures=$((failures + 1)); fi

SEND_ID="$(node -e "const f=require('$OUT/flow.json');console.log(f.nodes.find(n=>n.data?.summary==='发送日报').id)")"
cat >"$OUT/validate.json" <<EOF
{"ok": true, "data": {"valid": false, "issues": [
  {"level": "ERROR", "nodeId": "$SEND_ID", "path": "data.credentials.credentialsId", "message": "凭证不存在"},
  {"level": "ERROR", "nodeId": null, "path": "graph", "message": "图中存在环"}
]}}
EOF
expect 1 "result validate 写回 errors" node "$HERE/result.mjs" validate "$OUT/validate.json" --flow "$OUT/flow.json" --write-errors
if node -e "const f=require('$OUT/flow.json');process.exit(f.errors['$SEND_ID']===1&&Object.keys(f.errors).length===1?0:1)"; then
  echo "ok   errors 只计表单 ERROR、不计环"
else
  echo "FAIL errors 汇总不对"; failures=$((failures + 1))
fi

# --base：只改参数保留 id；同类型写了 name 也保留 id；remove 后新建同类型沿用旧 id；对不上才失败；切换类型换新 id；出口对不上失败
HTTP_ID="$(node -e "const f=require('$OUT/flow.json');console.log(f.nodes.find(n=>n.data?.summary==='拉取预报').id)")"
cp "$OUT/flow.json" "$OUT/base.json"
cat >"$OUT/patch.json" <<EOF
{"nodes":[{"id":"$HTTP_ID","parameters":{"timeout":20}}]}
EOF
expect 0 "build --base 只改参数" node "$HERE/build.mjs" "$OUT/patch.json" --base "$OUT/base.json" -o "$OUT/patched.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/patched.json');
const node=flow.nodes.find(n=>n.id==='$HTTP_ID');
if(!node) process.exit(1);
if(node.data.name!=='HttpRequestNode') process.exit(1);
if(node.data.parameters.timeout!==20) process.exit(1);
if(!node.data.parameters.url) process.exit(1);
"; then
  echo "ok   只改参数时 id 不变、参数合并"
else
  echo "FAIL 只改参数时 id 不变、参数合并"; failures=$((failures + 1))
fi

cat >"$OUT/same-type.json" <<EOF
{"nodes":[{"id":"$HTTP_ID","bundle":"buildify/core","name":"HttpRequestNode","summary":"拉取预报","parameters":{"timeout":30}}]}
EOF
expect 0 "build --base 同类型写了 name" node "$HERE/build.mjs" "$OUT/same-type.json" --base "$OUT/base.json" -o "$OUT/same-type-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/same-type-out.json');
const node=flow.nodes.find(n=>n.id==='$HTTP_ID');
if(!node) process.exit(1);
if(node.data.name!=='HttpRequestNode') process.exit(1);
if(node.data.parameters.timeout!==30) process.exit(1);
if(!node.data.parameters.url) process.exit(1);
if(flow.nodes.filter(n=>n.data?.name==='HttpRequestNode').length!==1) process.exit(1);
"; then
  echo "ok   同类型写了 name 时 id 不变、参数合并"
else
  echo "FAIL 同类型写了 name 时 id 不变、参数合并"; failures=$((failures + 1))
fi

cat >"$OUT/recreate.json" <<EOF
{"nodes":[{"key":"http2","id":"n-mintedXX","bundle":"buildify/core","name":"HttpRequestNode","summary":"再拉一次","parameters":{"url":"https://example.com"}}],"remove":["$HTTP_ID"]}
EOF
expect 0 "build --base remove 后新建同类型" node "$HERE/build.mjs" "$OUT/recreate.json" --base "$OUT/base.json" -o "$OUT/recreate-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/recreate-out.json');
const node=flow.nodes.find(n=>n.id==='$HTTP_ID');
if(!node) process.exit(1);
if(node.data.name!=='HttpRequestNode' || node.data.summary!=='再拉一次') process.exit(1);
if(node.data.parameters.url!=='https://example.com') process.exit(1);
if(flow.nodes.some(n=>n.id==='n-mintedXX')) process.exit(1);
if(flow.nodes.filter(n=>n.data?.name==='HttpRequestNode').length!==1) process.exit(1);
"; then
  echo "ok   remove 后新建同类型沿用旧 id"
else
  echo "FAIL remove 后新建同类型应沿用旧 id"; failures=$((failures + 1))
fi

cat >"$OUT/two-http.json" <<'EOF'
{"nodes":[
  {"key":"a","bundle":"buildify/core","name":"HttpRequestNode","summary":"拉取预报","parameters":{"url":"https://example.com/a"}},
  {"key":"b","bundle":"buildify/core","name":"HttpRequestNode","summary":"再拉一次","parameters":{"url":"https://example.com/b"}}
],"edges":[["a","b"]]}
EOF
expect 0 "build 两颗同类型" node "$HERE/build.mjs" "$OUT/two-http.json" -o "$OUT/two-http-base.json" --dir "$FIX/catalog" --no-layout
node -e "
const fs=require('node:fs');
const flow=require('$OUT/two-http-base.json');
const id=summary=>flow.nodes.find(n=>n.data.summary===summary).id;
fs.writeFileSync('$OUT/two-reuse.json', JSON.stringify({
  nodes: [
    {key:'a2', bundle:'buildify/core', name:'HttpRequestNode', summary:'拉取预报', parameters:{url:'https://example.com/a2'}},
    {key:'b2', bundle:'buildify/core', name:'HttpRequestNode', summary:'再拉一次', parameters:{url:'https://example.com/b2'}}
  ],
  remove: [id('拉取预报'), id('再拉一次')]
}));
fs.writeFileSync('$OUT/two-ambiguous.json', JSON.stringify({
  nodes: [
    {key:'a2', bundle:'buildify/core', name:'HttpRequestNode', summary:'左边请求', parameters:{url:'https://example.com/a2'}},
    {key:'b2', bundle:'buildify/core', name:'HttpRequestNode', summary:'右边请求', parameters:{url:'https://example.com/b2'}}
  ],
  remove: [id('拉取预报'), id('再拉一次')]
}));
fs.writeFileSync('$OUT/two-ids.json', JSON.stringify({a:id('拉取预报'), b:id('再拉一次')}));
"
expect 0 "build --base 同类型按 summary 沿用 id" node "$HERE/build.mjs" "$OUT/two-reuse.json" --base "$OUT/two-http-base.json" -o "$OUT/two-reuse-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/two-reuse-out.json');
const ids=require('$OUT/two-ids.json');
const node=summary=>flow.nodes.find(n=>n.data.summary===summary);
const a=node('拉取预报'), b=node('再拉一次');
if(!a || !b || a.id!==ids.a || b.id!==ids.b) process.exit(1);
if(a.data.parameters.url!=='https://example.com/a2' || b.data.parameters.url!=='https://example.com/b2') process.exit(1);
"; then
  echo "ok   两颗同类型按 summary 各沿用自己的 id"
else
  echo "FAIL 两颗同类型应按 summary 沿用旧 id"; failures=$((failures + 1))
fi
expect 1 "build --base 同类型对不上" node "$HERE/build.mjs" "$OUT/two-ambiguous.json" --base "$OUT/two-http-base.json" -o "$OUT/two-ambiguous-out.json" --dir "$FIX/catalog" --no-layout
if [ -e "$OUT/two-ambiguous-out.json" ]; then
  echo "FAIL 同类型对不上时不应写文件"; failures=$((failures + 1))
elif ! grep -q "类型没变" "$OUT/last.log" || ! grep -q "$(node -e "console.log(require('$OUT/two-ids.json').a)")" "$OUT/last.log"; then
  echo "FAIL 同类型对不上的报错没点出旧 id"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
else
  echo "ok   同类型对不上不写文件"
fi

cat >"$OUT/switch.json" <<EOF
{"nodes":[{"id":"$HTTP_ID","bundle":"buildify/core","name":"JsFunctionNode","summary":"组装报文",
  "parameters":{"code":"// 入参：msg\\n// 出参：下游整个 msg\\n\\n// --- 1. 返回 ---\\nreturn msg;"}}]}
EOF
expect 0 "build --base 切换类型" node "$HERE/build.mjs" "$OUT/switch.json" --base "$OUT/base.json" -o "$OUT/switched.json" --dir "$FIX/catalog" --no-layout
node - "$OUT/base.json" "$OUT/switched.json" "$HTTP_ID" <<'EOF' >"$OUT/assert-switch.log" 2>&1
const fs = require('node:fs')
const [basePath, switchedPath, oldId] = process.argv.slice(2)
const base = JSON.parse(fs.readFileSync(basePath, 'utf8'))
const flow = JSON.parse(fs.readFileSync(switchedPath, 'utf8'))
const fail = message => { console.error(message); process.exit(1) }
if (flow.nodes.some(node => node.id === oldId)) fail(`旧 id ${oldId} 还在画布上`)
const fresh = flow.nodes.find(node => node.data?.summary === '组装报文')
if (!fresh) fail('找不到切换后的节点')
if (!/^n-[A-Za-z0-9]{8}$/.test(fresh.id)) fail(`新 id 格式不对: ${fresh.id}`)
if (fresh.id === oldId) fail('切换后仍是旧 id')
if (fresh.data.name !== 'JsFunctionNode') fail('类型没换成 JsFunctionNode')
if ('url' in (fresh.data.parameters ?? {})) fail('旧节点参数 url 被带进了新节点')
if (!String(fresh.data.parameters?.code || '').includes('return msg')) fail('新参数 code 没写上')
const oldEdges = base.edges.filter(edge => edge.source === oldId || edge.target === oldId)
if (!oldEdges.length) fail('基线里没有连到旧节点的边')
for (const edge of oldEdges) {
  const source = edge.source === oldId ? fresh.id : edge.source
  const target = edge.target === oldId ? fresh.id : edge.target
  const found = flow.edges.find(item => item.source === source && item.target === target)
  if (!found) fail(`边没改接到新 id: ${source} → ${target}`)
  if (found.id !== `${source}_${target}`) fail(`边 id 没重算: ${found.id}`)
}
if (flow.edges.some(edge => edge.source === oldId || edge.target === oldId)) fail('还有边指向旧 id')
EOF
if [ $? -eq 0 ]; then echo "ok   切换类型换新 id 并改写边"; else echo "FAIL 切换类型换新 id 并改写边"; sed 's/^/     /' "$OUT/assert-switch.log"; failures=$((failures + 1)); fi

node -e "
const fs=require('node:fs');
const flow=JSON.parse(fs.readFileSync('$OUT/base.json','utf8'));
const edge=flow.edges.find(e=>e.source==='$HTTP_ID' && (e.data.relations||[]).some(r=>r.name==='Failure'));
if(!edge) throw new Error('找不到 Failure 出边');
edge.data.relations=[{name:'BogusExit',label:'假出口'}];
fs.writeFileSync('$OUT/base-bad-exit.json', JSON.stringify(flow,null,2)+'\n');
"
expect 1 "build --base 切换后出口对不上" node "$HERE/build.mjs" "$OUT/switch.json" --base "$OUT/base-bad-exit.json" -o "$OUT/switch-bad.json" --dir "$FIX/catalog" --no-layout
if [ -e "$OUT/switch-bad.json" ]; then
  echo "FAIL 出口对不上时不应写文件"
  failures=$((failures + 1))
else
  echo "ok   出口对不上时不写文件"
fi

if node "$HERE/build.mjs" --help | grep -q "spec 只写业务内容"; then echo "ok   build --help 打印 spec 格式"; else echo "FAIL build --help 没打印 spec 格式"; failures=$((failures + 1)); fi

expect 0 "build 展开 http 宏" node "$HERE/build.mjs" "$FIX/http-spec.json" -o "$OUT/http.json" --dir "$FIX/catalog"
if grep -q "^WARNING" "$OUT/last.log"; then
  echo "FAIL http 宏不应有 WARNING"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
node - "$OUT/http.json" <<'EOF' >"$OUT/assert-http.log" 2>&1
const flow = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'))
const fail = message => { console.error(message); process.exit(1) }
const byName = name => flow.nodes.filter(node => node.data?.name === name)
const [hook] = byName('WebhookTriggerNode')
const [check] = byName('ValidateNode')
const responses = byName('WebhookResponseNode')
if (!hook || !check || responses.length !== 3) fail('应展开成触发器 + 校验 + 三个应答（400、500、业务）')
const p = hook.data.parameters
if (JSON.stringify(p.methods) !== '["GET"]' || p.responseMode !== 'WebhookNode' || p.options?.cors?.enabled !== false) fail('触发器默认值不对')
if (JSON.stringify(p.options.cors.allowedMethods) !== '["GET"]') fail('CORS allowedMethods 应与 methods 一致')
const rules = check.data.parameters.rules
if (rules.length !== 3 || rules[0].check !== 'required' || rules[1].pattern !== '^\\d+$' || rules[2].skipIfMissing !== true) fail(`校验规则不对: ${JSON.stringify(rules)}`)
const invalid = responses.find(node => node.data.parameters.options?.responseStatusCode === 400)
if (!invalid) fail('没有 400 应答')
const edge = (from, to) => flow.edges.find(item => item.source === from.id && item.target === to.id)
if (!edge(hook, check)) fail('触发器没接到校验')
if (edge(check, invalid)?.data.relations[0].name !== 'Invalid') fail('Invalid 没接到 400 应答')
const failed = responses.find(node => node.data.parameters.options?.responseStatusCode === 500)
if (!failed) fail('没有 500 应答')
if (edge(check, failed)?.data.relations[0].name !== 'Failure') fail('校验节点的 Failure 没接到 500 应答')
const reply = responses.find(node => node !== invalid && node !== failed)
if (edge(check, reply)?.data.relations[0].name !== 'Success') fail('宏 key 出发的边应接在校验通过之后')
if (edge(hook, reply)) fail('不应从触发器直接连到应答')
EOF
if [ $? -eq 0 ]; then echo "ok   http 宏内容断言"; else echo "FAIL http 宏内容断言"; sed 's/^/     /' "$OUT/assert-http.log"; failures=$((failures + 1)); fi

node -e "
const fs=require('node:fs');
const flow=require('$OUT/http.json');
const id=pred=>flow.nodes.find(pred).id;
fs.writeFileSync('$OUT/http-ids.json', JSON.stringify({
  hook: id(n=>n.data?.name==='WebhookTriggerNode'),
  check: id(n=>n.data?.name==='ValidateNode'),
  bad: id(n=>n.data?.parameters?.options?.responseStatusCode===400),
  err: id(n=>n.data?.parameters?.options?.responseStatusCode===500)
}));
"
cat >"$OUT/http-edit.json" <<'EOF'
{"nodes":[
  {"key":"api","http":{"method":"GET","path":"/orders/:id",
    "validate":["pathParams.id",["pathParams.id","pattern","^\\d{1,20}$"],["query.size","max",100,{"skipIfMissing":true}]]}}
]}
EOF
expect 0 "build --base 改 http 校验" node "$HERE/build.mjs" "$OUT/http-edit.json" --base "$OUT/http.json" -o "$OUT/http-edit-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/http-edit-out.json');
const ids=require('$OUT/http-ids.json');
const node=id=>flow.nodes.find(n=>n.id===id);
const check=node(ids.check);
if(!node(ids.hook) || !check || !node(ids.bad) || !node(ids.err)) process.exit(1);
const pattern=check.data.parameters.rules.find(rule=>rule.pattern);
if(pattern?.pattern!=='^\\\\d{1,20}$') process.exit(1);
if(flow.nodes.filter(n=>n.data?.name==='WebhookTriggerNode').length!==1) process.exit(1);
if(flow.nodes.filter(n=>n.data?.name==='ValidateNode').length!==1) process.exit(1);
"; then
  echo "ok   改校验规则时触发器、校验、400、500 的 id 不变"
else
  echo "FAIL 改 http 校验不应更换节点 id"; failures=$((failures + 1))
fi
cat >"$OUT/http-other.json" <<'EOF'
{"nodes":[{"key":"other","http":{"method":"POST","path":"/other","validate":[]}}]}
EOF
expect 0 "build --base 另加一条接口" node "$HERE/build.mjs" "$OUT/http-other.json" --base "$OUT/http.json" -o "$OUT/http-other-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/http-other-out.json');
const ids=require('$OUT/http-ids.json');
const hooks=flow.nodes.filter(n=>n.data?.name==='WebhookTriggerNode');
const added=hooks.find(n=>n.data?.parameters?.path==='/other');
if(hooks.length!==2 || !added || added.id===ids.hook) process.exit(1);
if(!flow.nodes.some(n=>n.id===ids.hook && n.data.parameters.path==='/orders/:id')) process.exit(1);
"; then
  echo "ok   新增另一条接口不占用已有触发器 id"
else
  echo "FAIL 新增接口不应沿用已有触发器 id"; failures=$((failures + 1))
fi

cat >"$OUT/http-js.json" <<'EOF'
{"nodes":[
  {"key":"api","http":{"method":"GET","path":"/echo/:id","validate":["pathParams.id"]}},
  {"key":"work","bundle":"buildify/core","name":"JsFunctionNode","summary":"组装结果",
   "parameters":{"code":"// 入参：msg.pathParams.id；出参：{ id }\n\n// --- 1. 返回 ---\nreturn { id: msg.pathParams.id };"}},
  {"key":"reply","bundle":"buildify/core","name":"WebhookResponseNode","summary":"返回结果",
   "parameters":{"responseType":"custom","outputType":"json","jsonValue":"={{msg}}"}}
],"edges":[["api","work"],["work","reply"]]}
EOF
expect 0 "http 宏自动接 Failure" node "$HERE/build.mjs" "$OUT/http-js.json" -o "$OUT/http-js-out.json" --dir "$FIX/catalog" --no-layout
if grep -q "^WARNING" "$OUT/last.log"; then
  echo "FAIL 接好 Failure 后不应有 WARNING"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
elif node -e "
const flow=require('$OUT/http-js-out.json');
const errs=flow.nodes.filter(n=>n.data?.parameters?.options?.responseStatusCode===500);
const js=flow.nodes.find(n=>n.data?.name==='JsFunctionNode');
const check=flow.nodes.find(n=>n.data?.name==='ValidateNode');
const hit=node=>errs.find(n=>flow.edges.some(e=>e.source===node.id&&e.target===n.id&&(e.data.relations||[]).some(r=>r.name==='Failure')));
const jsErr=hit(js), checkErr=hit(check);
const one=n=>flow.edges.filter(e=>e.target===n.id).length===1;
process.exit(errs.length===2 && jsErr && checkErr && jsErr!==checkErr && one(jsErr) && one(checkErr)?0:1)"; then
  echo "ok   每个 Failure 接到自己的 500 应答"
else
  echo "FAIL JS 的 Failure 没接到自己的 500 应答"; failures=$((failures + 1))
fi
sed 's/"validate":\["pathParams.id"\]/"validate":["pathParams.id"],"onError":false/' "$OUT/http-js.json" >"$OUT/http-js-off.json"
expect 0 "onError false 时照常生成" node "$HERE/build.mjs" "$OUT/http-js-off.json" -o "$OUT/http-js-off-out.json" --dir "$FIX/catalog" --no-layout
if grep -q "走不到 Webhook 响应" "$OUT/last.log" && grep -q "组装结果 的 Failure" "$OUT/last.log"; then
  echo "ok   预校验提示走不到应答的出口"
else
  echo "FAIL 预校验没提示走不到应答的出口"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi

sed 's/"validate":\["pathParams.id"\]/"validate":["pathParams.id"],"errorShared":true/' "$OUT/http-js.json" >"$OUT/http-js-shared.json"
expect 0 "errorShared 共用一个 500" node "$HERE/build.mjs" "$OUT/http-js-shared.json" -o "$OUT/http-js-shared-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/http-js-shared-out.json');
const errs=flow.nodes.filter(n=>n.data?.parameters?.options?.responseStatusCode===500);
const ins=errs.length===1?flow.edges.filter(e=>e.target===errs[0].id).length:0;
process.exit(errs.length===1 && ins===2?0:1)"; then
  echo "ok   errorShared 仍是一个 500 应答"
else
  echo "FAIL errorShared 没有共用一个 500 应答"; failures=$((failures + 1))
fi

cat >"$OUT/http-group.json" <<'EOF'
{"nodes":[
  {"key":"g","group":"处理"},
  {"key":"api","parent":"g","http":{"method":"GET","path":"/x","validate":["query.a"]}},
  {"key":"work","parent":"g","bundle":"buildify/core","name":"JsFunctionNode","summary":"组装",
   "parameters":{"code":"// 入参：msg.query.a；出参：{ a }\n\n// --- 1. 返回 ---\nreturn { a: msg.query.a };"}},
  {"key":"reply","parent":"g","bundle":"buildify/core","name":"WebhookResponseNode","summary":"返回",
   "parameters":{"responseType":"custom","outputType":"json","jsonValue":"={{msg}}"}}
],"edges":[["api","work"],["work","reply"]]}
EOF
expect 0 "分组内就近 500" node "$HERE/build.mjs" "$OUT/http-group.json" -o "$OUT/http-group-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/http-group-out.json');
const g=flow.nodes.find(n=>n.type==='group');
const errs=flow.nodes.filter(n=>n.data?.parameters?.options?.responseStatusCode===500);
process.exit(g && errs.length===2 && errs.every(n=>n.parentNode===g.id)?0:1)"; then
  echo "ok   分组内的 500 应答留在组里"
else
  echo "FAIL 分组内的 500 应答没跟着来源"; failures=$((failures + 1))
fi

JS='// 入参：msg；出参：msg\n\n// --- 1. 返回 ---\nreturn msg;'
cat >"$OUT/per-source.json" <<EOF
{"nodes":[
  {"key":"a","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤甲","parameters":{"code":"$JS"}},
  {"key":"b","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤乙","parameters":{"code":"$JS"}},
  {"key":"note","perSource":true,"bundle":"buildify/core","name":"JsFunctionNode","summary":"组装告警","parameters":{"code":"$JS"}},
  {"key":"send","bundle":"buildify/dingtalk-bot","name":"SendMarkdownMsgNode","summary":"发送告警","parameters":{"title":"失败","text":"请处理"}},
  {"key":"done","bundle":"buildify/core","name":"JsFunctionNode","summary":"收尾","parameters":{"code":"$JS"}}
],"edges":[["a","note","Failure"],["b","note","Failure"],["note","send"],["send","done"],["a","done"]]}
EOF
expect 0 "perSource 复制独占下游" node "$HERE/build.mjs" "$OUT/per-source.json" -o "$OUT/per-source-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/per-source-out.json');
const notes=flow.nodes.filter(n=>n.data?.summary==='组装告警');
const sends=flow.nodes.filter(n=>n.data?.summary==='发送告警');
const done=flow.nodes.find(n=>n.data?.summary==='收尾');
const one=n=>flow.edges.filter(e=>e.target===n.id).length===1;
const sendTargetsDone=sends.every(n=>flow.edges.some(e=>e.source===n.id&&e.target===done.id));
process.exit(notes.length===2 && sends.length===2 && notes.every(one) && sendTargetsDone && flow.edges.filter(e=>e.target===done.id).length===3?0:1)"; then
  echo "ok   perSource 复制告警链，共享下游不复制"
else
  echo "FAIL perSource 复制结果不对"; failures=$((failures + 1))
fi
node -e "
const fs=require('node:fs');
const spec=JSON.parse(fs.readFileSync('$OUT/per-source.json','utf8'));
for (const node of spec.nodes) delete node.perSource;
fs.writeFileSync('$OUT/per-source-auto.json', JSON.stringify(spec));
for (const node of spec.nodes) if (node.key==='note') node.perSource=false;
fs.writeFileSync('$OUT/per-source-plain.json', JSON.stringify(spec));
"
expect 0 "不写 perSource 时收口节点自动拆开" node "$HERE/build.mjs" "$OUT/per-source-auto.json" -o "$OUT/per-source-auto-out.json" --dir "$FIX/catalog" --no-layout
if grep -q "收口节点" "$OUT/last.log"; then
  echo "FAIL 自动拆开后不应再报收口节点"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
elif node -e "
const flow=require('$OUT/per-source-auto-out.json');
const notes=flow.nodes.filter(n=>n.data?.summary==='组装告警');
const sends=flow.nodes.filter(n=>n.data?.summary==='发送告警');
process.exit(notes.length===2 && sends.length===2 && notes.every(n=>flow.edges.filter(e=>e.target===n.id).length===1)?0:1)"; then
  echo "ok   告警链按来源复制，每份只有一条入边"
else
  echo "FAIL 收口节点没有自动拆开"; failures=$((failures + 1))
fi
expect 0 "perSource false 保持共用" node "$HERE/build.mjs" "$OUT/per-source-plain.json" -o "$OUT/per-source-plain-out.json" --dir "$FIX/catalog" --no-layout
if grep -q "收口节点：2 条入边汇到这里（来源：步骤甲、步骤乙）" "$OUT/last.log" \
  && [ "$(node -e "const f=require('$OUT/per-source-plain-out.json');console.log(f.nodes.filter(n=>n.data?.summary==='组装告警').length)")" = 1 ]; then
  echo "ok   perSource false 不拆开，报收口节点并列出来源"
else
  echo "FAIL perSource false 的结果不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
PLAIN_ID=$(node -e "const f=require('$OUT/per-source-plain-out.json');process.stdout.write(f.nodes.find(n=>n.data?.summary==='组装告警').id)")
printf '%s\n' "{\"nodes\":[{\"id\":\"$PLAIN_ID\",\"perSource\":true}]}" >"$OUT/per-source-base.json"
printf '%s\n' '{"nodes":[]}' >"$OUT/patch-none.json"
expect 0 "--base 只改参数时不拆已有收口节点" node "$HERE/build.mjs" "$OUT/patch-none.json" --base "$OUT/per-source-plain-out.json" -o "$OUT/per-source-keep.json" --dir "$FIX/catalog" --no-layout
if grep -q "收口节点" "$OUT/last.log" \
  && [ "$(node -e "const f=require('$OUT/per-source-keep.json');console.log(f.nodes.filter(n=>n.data?.summary==='组装告警').length)")" = 1 ]; then
  echo "ok   已有收口节点只报不拆"
else
  echo "FAIL 已有收口节点被自动拆开或没报"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
expect 0 "perSource 改已有" node "$HERE/build.mjs" "$OUT/per-source-base.json" --base "$OUT/per-source-plain-out.json" -o "$OUT/per-source-base-out.json" --dir "$FIX/catalog" --no-layout
if node -e "
const flow=require('$OUT/per-source-base-out.json');
const notes=flow.nodes.filter(n=>n.data?.summary==='组装告警');
const sends=flow.nodes.filter(n=>n.data?.summary==='发送告警');
process.exit(notes.length===2 && sends.length===2?0:1)"; then
  echo "ok   --base 上 perSource 拆开已有共用节点"
else
  echo "FAIL --base 上 perSource 没拆开"; failures=$((failures + 1))
fi

# 交叉：a→d 与 b→c 斜穿一次；p→q 是回边（目标在上游），不计
# （build --base 的底稿比较放在「定时告警就近排版」之后，复用三步告警的 spec）
write_cross() {
  node -e '
const node = (id, x, y) => ({ id, type: "default", position: { x, y }, data: { summary: id, icon: "js.svg" } })
const edge = (s, t) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name: "Success", label: "成功" }] } })
const edges = [edge("a","d"), edge("p","q")]
if (process.argv[1] === "cross") edges.push(edge("b","c"))
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: [node("a",0,0), node("b",300,0), node("c",0,200), node("d",300,200), node("p",-300,400), node("q",700,-200)], edges }))
' "$1" >"$2"
}
write_cross cross "$OUT/cross.json"
write_cross plain "$OUT/cross-base.json"
expect 0 "check 报连线交叉" node "$HERE/check.mjs" "$OUT/cross.json"
if grep -q "连线交叉约 1 处" "$OUT/last.log" && grep -q "a → d（1 处）" "$OUT/last.log" && grep -q "b → c（1 处）" "$OUT/last.log"; then
  echo "ok   交叉数不计回边，并点名交叉的边"
else
  echo "FAIL 交叉计数或点名不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
expect 0 "check --max-crossings 放宽" node "$HERE/check.mjs" "$OUT/cross.json" --max-crossings 1
if grep -q "连线交叉" "$OUT/last.log"; then echo "FAIL 阈值内不应报交叉"; failures=$((failures + 1)); else echo "ok   阈值内不报交叉"; fi
expect 0 "check --baseline 比底稿" node "$HERE/check.mjs" "$OUT/cross.json" --max-crossings 5 --baseline "$OUT/cross-base.json"
if grep -q "比底稿多 1 处" "$OUT/last.log"; then echo "ok   比底稿多时报交叉"; else echo "FAIL 没报比底稿多"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
cat >"$OUT/near.json" <<EOF
{"nodes":[
  {"key":"api","http":{"method":"GET","path":"/p","validate":["query.a"]}},
  {"key":"s1","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤一","parameters":{"code":"$JS"}},
  {"key":"s2","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤二","parameters":{"code":"$JS"}},
  {"key":"s3","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤三","parameters":{"code":"$JS"}},
  {"key":"s4","bundle":"buildify/core","name":"JsFunctionNode","summary":"步骤四","parameters":{"code":"$JS"}},
  {"key":"reply","bundle":"buildify/core","name":"WebhookResponseNode","summary":"返回结果","parameters":{"responseType":"custom","outputType":"json","jsonValue":"={{msg}}"}}
],"edges":[["api","s1"],["s1","s2"],["s2","s3"],["s3","s4"],["s4","reply"]]}
EOF
expect 0 "五步接口就近 500 排版" node "$HERE/build.mjs" "$OUT/near.json" -o "$OUT/near-out.json" --dir "$FIX/catalog"
if grep -qE "连线交叉|收口节点" "$OUT/last.log"; then
  echo "FAIL 每个失败一颗应答时不应有交叉或收口"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
else
  echo "ok   单节点失败处理没有交叉"
fi
cat >"$OUT/alarm-layout.json" <<EOF
{"nodes":[
  {"key":"cron","bundle":"buildify/core","name":"SchedulerNode","summary":"每天8点","parameters":{"triggerType":"daily","triggerHours":8}},
  {"key":"a","bundle":"buildify/core","name":"JsFunctionNode","summary":"拉取","parameters":{"code":"$JS"}},
  {"key":"b","bundle":"buildify/core","name":"JsFunctionNode","summary":"转换","parameters":{"code":"$JS"}},
  {"key":"c","bundle":"buildify/core","name":"JsFunctionNode","summary":"写入","parameters":{"code":"$JS"}},
  {"key":"note","perSource":true,"bundle":"buildify/core","name":"JsFunctionNode","summary":"组装告警","parameters":{"code":"$JS"}},
  {"key":"send","bundle":"buildify/dingtalk-bot","name":"SendMarkdownMsgNode","summary":"失败告警","parameters":{"title":"失败","text":"请处理"}}
],"edges":[["cron","a"],["a","b"],["b","c"],["a","note","Failure"],["b","note","Failure"],["c","note","Failure"],["note","send"]]}
EOF
expect 0 "定时告警就近排版" node "$HERE/build.mjs" "$OUT/alarm-layout.json" -o "$OUT/alarm-layout-out.json" --dir "$FIX/catalog"

# build --base 自动和底稿比：共用告警排在尽头没有交叉，按来源拆成三段两节点告警链后相邻两份会交叉
sed 's/"perSource":true/"perSource":false/' "$OUT/alarm-layout.json" >"$OUT/alarm-shared.json"
expect 0 "排版后的共用告警底稿" node "$HERE/build.mjs" "$OUT/alarm-shared.json" -o "$OUT/cross-draft.json" --dir "$FIX/catalog"
if grep -q "连线交叉" "$OUT/last.log"; then echo "FAIL 共用告警底稿不应有交叉"; failures=$((failures + 1)); fi
DRAFT_NOTE=$(node -e "const f=require('$OUT/cross-draft.json');process.stdout.write(f.nodes.find(n=>n.data?.summary==='组装告警').id)")
printf '%s\n' "{\"nodes\":[{\"id\":\"$DRAFT_NOTE\",\"perSource\":true}]}" >"$OUT/cross-patch.json"
expect 0 "build --base 拆开后比底稿" node "$HERE/build.mjs" "$OUT/cross-patch.json" --base "$OUT/cross-draft.json" -o "$OUT/cross-split.json" --dir "$FIX/catalog"
if grep -q "比底稿多" "$OUT/last.log"; then
  echo "ok   build --base 交叉变多时报出来"
else
  echo "FAIL build --base 没和底稿比较交叉"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
if node - "$OUT/near-out.json" "$OUT/alarm-layout-out.json" <<'EOF'
const fs = require('node:fs')
const fail = message => { console.error(message); process.exit(1) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const same = values => values.every(value => value === values[0])

const http = read(process.argv[2])
const byId = new Map(http.nodes.map(node => [node.id, node]))
const summary = node => node?.data?.summary || ''
const mainNames = ['接收请求', '校验参数', '步骤一', '步骤二', '步骤三', '步骤四', '返回结果']
const main = mainNames.map(name => http.nodes.find(node => summary(node) === name))
if (main.some(node => !node)) fail('五步接口缺主流程节点')
if (!same(main.map(node => node.position.x))) fail('五步接口主流程不在同一列')
const step = { '接收请求': 132, '校验参数': 178, '步骤一': 162, '步骤二': 162, '步骤三': 162, '步骤四': 162 }
for (let index = 1; index < main.length; index++) {
  const dy = main[index].position.y - main[index - 1].position.y
  const want = step[summary(main[index - 1])]
  if (dy !== want) fail(`${summary(main[index - 1])} 到下一张层距 ${dy}，应是 ${want}`)
}
for (const node of http.nodes.filter(item => summary(item) === '处理失败')) {
  const source = byId.get(http.edges.find(edge => edge.target === node.id).source)
  const sourceIndex = main.findIndex(item => item.id === source.id)
  const next = main[sourceIndex + 1]
  if (!next || node.position.y !== next.position.y) fail(`${summary(source)} 的失败节点不在下一层`)
  if (node.position.x <= source.position.x + 190) fail(`${summary(source)} 的失败节点没有放到右侧`)
}

const alarm = read(process.argv[3])
const alarmBy = new Map(alarm.nodes.map(node => [node.id, node]))
const column = ['每天8点', '拉取', '转换', '写入'].map(name => alarm.nodes.find(node => summary(node) === name))
if (!same(column.map(node => node.position.x))) fail('定时流程主流程不在同一列')
const notes = alarm.nodes.filter(node => summary(node) === '组装告警')
for (const note of notes) {
  const source = alarmBy.get(alarm.edges.find(edge => edge.target === note.id).source)
  const sourceIndex = column.findIndex(item => item.id === source.id)
  const next = column[sourceIndex + 1]
  const wantY = next ? next.position.y : source.position.y + 132
  if (note.position.y !== wantY) fail('组装告警没有比来源低一层')
  const send = alarm.nodes.find(node => summary(node) === '失败告警'
    && alarm.edges.some(edge => edge.source === note.id && edge.target === node.id))
  if (!send) fail('组装告警没有接到失败告警')
  if (send.position.x !== note.position.x) fail('失败告警没有在组装告警正下方')
  if (send.position.y !== note.position.y + 132) fail('失败告警没有紧挨着组装告警')
}
const lanes = [...new Set(notes.map(node => node.position.x))].sort((a, b) => a - b)
if (lanes.length < 2 || lanes[1] < lanes[0] + 190) fail('重叠的告警块没有挪到第二条道')
EOF
then
  echo "ok   竖排主流程同一列，其余在旁边"
else
  echo "FAIL 竖排主流程没有排成一条直线"; failures=$((failures + 1))
fi

write_flow() {
  node -e "$1" >"$2"
}
write_flow '
const node = (id, extra) => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id }, ...extra })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["a","b","m1","m2","c"].map(id => node(id)).concat([node("tall", { style: { width: 190, height: 400 } })]),
  edges: [edge("a","b","Success"), edge("b","m1","是"), edge("m1","m2","Success"), edge("m2","c","Success"), edge("b","tall","否"), edge("tall","c","Success")],
}))
' "$OUT/rejoin.json"
expect 0 "竖排汇回" node "$HERE/layout.mjs" "$OUT/rejoin.json" -o "$OUT/rejoin-out.json"
write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["a","b","c","p","q","r"].map(node),
  edges: [edge("a","b","Success"), edge("b","c","Success"), edge("b","p","Failure"), edge("p","q","Success"), edge("c","r","Failure")],
}))
' "$OUT/lanes.json"
expect 0 "竖排分道" node "$HERE/layout.mjs" "$OUT/lanes.json" -o "$OUT/lanes-out.json"
write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["a","b","c","s1","s2","s3","s4","s5"].map(node),
  edges: [edge("a","b","Success"), edge("b","c","Success"), edge("b","s1","Failure"), edge("s1","s2","Success"), edge("s2","s3","Success"), edge("s3","s4","Success"), edge("s4","s5","Success")],
}))
' "$OUT/long-side.json"
expect 0 "竖排长失败链" node "$HERE/layout.mjs" "$OUT/long-side.json" -o "$OUT/long-side-out.json"
if node - "$OUT/rejoin-out.json" "$OUT/lanes-out.json" "$OUT/long-side-out.json" <<'EOF'
const fs = require('node:fs')
const fail = message => { console.error(message); process.exit(1) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const at = (flow, id) => flow.nodes.find(node => node.id === id)
const columnX = (flow, ids) => {
  const nodes = ids.map(id => at(flow, id))
  if (!nodes.every(node => node.position.x === nodes[0].position.x)) fail(`${ids.join('-')} 不在同一列`)
  return nodes
}
const rejoin = read(process.argv[2])
const main = columnX(rejoin, ['m1', 'm2', 'c'])
const top = at(rejoin, 'a')
const fork = at(rejoin, 'b')
if (fork.position.y - top.position.y !== 132) fail('单出口层距不是 74')
if (main[0].position.y - fork.position.y !== 162) fail('两个出口层距不是 104')
const tall = at(rejoin, 'tall')
const mid = (main[0].position.x + tall.position.x) / 2 + 95
if (Math.abs(fork.position.x + 95 - mid) > 0.5) fail('没有失败出口的分叉没有居中')
if (top.position.x !== fork.position.x) fail('分叉上面的单出口节点没有跟着对齐')
if (tall.position.y !== main[0].position.y) fail('否支路没有落到下一层')
if (tall.position.x <= main[0].position.x + 190) fail('否支路没有放到右侧')
if (at(rejoin, 'c').position.y < tall.position.y + 400 + 74) fail('汇回点没有留在否支路下面')
const lanes = read(process.argv[3])
const laneMain = columnX(lanes, ['a', 'b', 'c'])
if (at(lanes, 'p').position.y !== laneMain[2].position.y) fail('第一块没有落到下一层')
if (at(lanes, 'q').position.x !== at(lanes, 'p').position.x) fail('块内没有往下排')
if (at(lanes, 'r').position.y !== laneMain[2].position.y + 132) fail('末端支路没有再低一层')
if (at(lanes, 'r').position.x < at(lanes, 'p').position.x + 190) fail('重叠的块没有往右挪')
const side = read(process.argv[4])
columnX(side, ['a', 'b', 'c'])
if (['s1', 's2', 's3', 's4', 's5'].some(id => at(side, id).position.x === at(side, 'a').position.x)) {
  fail('更长的失败链被当成了主流程')
}
EOF
then
  echo "ok   汇回点下移，重叠块分道，长失败链仍在旁边"
else
  echo "FAIL 竖排分块结果不对"; failures=$((failures + 1))
fi

write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name: "Success", label: "成功" }] } })
process.stdout.write(JSON.stringify({ nodes: ["a","b","c","d"].map(node), edges: [edge("a","c"), edge("b","c"), edge("c","d")] }))
' "$OUT/merge.json"
expect 0 "竖排多入口" node "$HERE/layout.mjs" "$OUT/merge.json" -o "$OUT/merge-tb.json"
expect 0 "竖排多入口 --check" node "$HERE/layout.mjs" "$OUT/merge-tb.json" --check
expect 0 "横排多入口" node "$HERE/layout.mjs" "$OUT/merge.json" --direction LR -o "$OUT/merge-lr.json"
expect 0 "横排多入口 --check" node "$HERE/layout.mjs" "$OUT/merge-lr.json" --check
if node - "$OUT/merge-tb.json" "$OUT/merge-lr.json" <<'EOF'
const fs = require('node:fs')
const fail = message => { console.error(message); process.exit(1) }
const check = (file, flowKey, crossKey, crossSize) => {
  const flow = JSON.parse(fs.readFileSync(file, 'utf8'))
  const at = id => flow.nodes.find(node => node.id === id).position
  const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(at)
  if (a[flowKey] !== b[flowKey]) fail(`${file}: 两个入口不在同一排`)
  if (Math.abs(a[crossKey] - b[crossKey]) < crossSize) fail(`${file}: 两个入口叠在一起`)
  const mid = (a[crossKey] + b[crossKey]) / 2
  if (Math.abs(mid - c[crossKey]) > 0.5) fail(`${file}: 入口没有以汇入节点为中心`)
  if (c[crossKey] !== d[crossKey]) fail(`${file}: 汇入节点和后面的主流程不在一条直线`)
  if (!(c[flowKey] > a[flowKey])) fail(`${file}: 汇入节点应在入口之后`)
}
check(process.argv[2], 'y', 'x', 190)
check(process.argv[3], 'x', 'y', 58)
EOF
then
  echo "ok   多个入口同排，并以汇入节点为中心"
else
  echo "FAIL 多入口没有同排居中"; failures=$((failures + 1))
fi

node <<'EOF' >"$OUT/lr-spec.json"
const nodes = ['a','b','c','d','e'].map(id => ({ id, type: 'default', position: { x: 0, y: 0 }, data: { summary: id } }))
const edge = (s, t, name, label) => ({ id: s + '_' + t, source: s, target: t, data: { relations: [{ name, label }] } })
process.stdout.write(JSON.stringify({ direction: 'LR', nodes, edges: [
  edge('a','b','Success','成功'), edge('a','d','Failure','失败'), edge('a','e','Invalid','无效'),
  edge('b','c','Success','这是一段很长的出口说明文字'),
]}))
EOF
expect 0 "横排主列" node "$HERE/layout.mjs" "$OUT/lr-spec.json" --direction LR -o "$OUT/lr-out.json"
if node - "$OUT/lr-out.json" <<'EOF'
const flow = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'))
const fail = message => { console.error(message); process.exit(1) }
const at = id => flow.nodes.find(node => node.id === id)
const main = ['a','b','c'].map(at)
if (!main.every(node => node.position.y === main[0].position.y)) fail('横排主流程不在同一行')
if (main[1].position.x - main[0].position.x !== 360) fail('三个出口的横排层距不是 170')
if (main[2].position.x - main[1].position.x <= 360) fail('长出口文字没有把横排层距加大')
const side = at('d')
if (side.position.x !== main[1].position.x || side.position.y <= main[0].position.y) fail('横排支路没有落到下一列的下方')
EOF
then
  echo "ok   横排主流程同一行，支路在下方，长文字加大层距"
else
  echo "FAIL 横排主列不对"; failures=$((failures + 1))
fi

write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["a","j","y","n","r"].map(node),
  edges: [edge("a","j","Success"), edge("j","y","是"), edge("j","n","否"), edge("y","r","Success")],
}))
' "$OUT/center.json"
expect 0 "竖排分叉居中" node "$HERE/layout.mjs" "$OUT/center.json" -o "$OUT/center-out.json"
write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["a","j","y","n","f"].map(node),
  edges: [edge("a","j","Success"), edge("j","y","是"), edge("j","n","否"), edge("j","f","Failure")],
}))
' "$OUT/center-fail.json"
expect 0 "含失败出口不居中" node "$HERE/layout.mjs" "$OUT/center-fail.json" -o "$OUT/center-fail-out.json"
write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "LR",
  nodes: ["a","j","y","n"].map(node),
  edges: [edge("a","j","Success"), edge("j","y","是"), edge("j","n","否")],
}))
' "$OUT/center-lr.json"
expect 0 "横排分叉居中" node "$HERE/layout.mjs" "$OUT/center-lr.json" --direction LR -o "$OUT/center-lr-out.json"
if node - "$OUT/center-out.json" "$OUT/center-fail-out.json" "$OUT/center-lr-out.json" <<'EOF'
const fs = require('node:fs')
const fail = message => { console.error(message); process.exit(1) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const at = (flow, id) => flow.nodes.find(node => node.id === id)
const center = read(process.argv[2])
const column = ['y', 'r'].map(id => at(center, id))
if (!column.every(node => node.position.x === column[0].position.x)) fail('是支路没有留在主列')
const yes = at(center, 'y')
const no = at(center, 'n')
const fork = at(center, 'j')
const mid = (yes.position.x + no.position.x) / 2
if (Math.abs(fork.position.x - mid) > 0.5) fail(`竖排分叉 x=${fork.position.x}，应居中到 ${mid}`)
if (at(center, 'a').position.x !== fork.position.x) fail('分叉上面的单出口节点没有和它竖直对齐')
const kept = read(process.argv[3])
if (at(kept, 'j').position.x !== at(kept, 'a').position.x) fail('含失败出口的分叉被挪离主列')
const horizontal = read(process.argv[4])
const yes2 = at(horizontal, 'y')
const side = at(horizontal, 'n')
const parent = at(horizontal, 'j')
const yMid = (yes2.position.y + side.position.y) / 2
if (Math.abs(parent.position.y - yMid) > 0.5) fail(`横排分叉 y=${parent.position.y}，应居中到 ${yMid}`)
if (at(horizontal, 'a').position.y !== parent.position.y) fail('横排分叉前面的单出口节点没有和它对齐')
EOF
then
  echo "ok   没有失败出口的分叉居中，含失败出口的留在主列"
else
  echo "FAIL 分叉居中不对"; failures=$((failures + 1))
fi

write_flow '
const node = id => ({ id, type: "default", position: { x: 0, y: 0 }, data: { summary: id } })
const edge = (s, t, name) => ({ id: s + "_" + t, source: s, target: t, data: { relations: [{ name, label: name }] } })
process.stdout.write(JSON.stringify({ direction: "TB",
  nodes: ["recv","download","tip","other","e1","e2","dlFail","asr","asrFail","reply"].map(node),
  edges: [edge("recv","download","语音"), edge("recv","tip","消息被拦截"), edge("recv","other","其他消息"),
    edge("tip","e1","Success"), edge("tip","e2","Success"),
    edge("download","asr","Success"), edge("download","dlFail","Failure"),
    edge("asr","reply","Success"), edge("asr","asrFail","Failure")],
}))
' "$OUT/switch.json"
expect 0 "多路分支加失败" node "$HERE/layout.mjs" "$OUT/switch.json" -o "$OUT/switch-out.json"
if node - "$OUT/switch-out.json" <<'EOF'
const flow = JSON.parse(require('node:fs').readFileSync(process.argv[2], 'utf8'))
const fail = message => { console.error(message); process.exit(1) }
const at = id => flow.nodes.find(node => node.id === id).position
const lane = at('download').x + 190 + 48
if (at('dlFail').x !== lane || at('dlFail').y !== at('asr').y) fail(`下载失败在 ${at('dlFail').x},${at('dlFail').y}，应紧挨下载的下一层`)
if (at('asrFail').x !== lane) fail('识别失败没有在第一条道')
const tipLeft = Math.min(at('tip').x, at('e1').x, at('e2').x)
if (tipLeft < at('dlFail').x + 190 + 48) fail('拦截分支没有让出失败的那条道')
if (!(at('other').x > at('tip').x)) fail('分支没有按出口顺序从左到右')
EOF
then
  echo "ok   失败处理先占近道，其他分支按出口顺序往外排"
else
  echo "FAIL 多路分支挤走了失败节点"; failures=$((failures + 1))
fi

expect 0 "draft 看没有默认值的节点" node "$HERE/draft.mjs" "$OUT/http-js-out.json" --dir "$FIX/catalog"
if grep -q "不在缓存里" "$OUT/last.log"; then
  echo "FAIL JS 节点没有默认值不应算成缺缓存"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
else
  echo "ok   draft 不把没有默认值当成缺缓存"
fi

expect 0 "draft 输出 spec 视图" node "$HERE/draft.mjs" "$OUT/http.json" --dir "$FIX/catalog"
if grep -q '"Invalid"\]  # 校验参数 → 参数错误' "$OUT/last.log" && grep -q 'rules = ' "$OUT/last.log" && ! grep -q 'keepOtherFields' "$OUT/last.log"; then
  echo "ok   draft 列出边和改过的参数、省掉默认值"
else
  echo "FAIL draft 视图内容不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi

expect 0 "build 预校验写入风险" node "$HERE/build.mjs" "$FIX/lint-spec.json" -o "$OUT/lint.json" --dir "$FIX/catalog" --no-layout
for needle in "没有 WHERE" "注入风险" "数据一致性" "jwtAuth"; do
  if grep -q "$needle" "$OUT/last.log"; then echo "ok   预校验提示 $needle"; else echo "FAIL 预校验没提示 $needle"; failures=$((failures + 1)); fi
done

cat >"$OUT/deploy.json" <<'EOF'
{"ok": true, "data": {"deployStatus": "success_with_warnings", "versionName": "v20261115-180000",
  "summary": {"projectName": "测试项目", "workflowName": "回显", "servers": [
    {"workerName": "mac", "remark": "", "isOnline": false, "deployStatus": "failed", "message": "connection refused"}],
    "credentials": [{"name": "mysql-prod", "displayName": "生产只读"}]}}}
EOF
expect 0 "result deploy 有警告也算通过" node "$HERE/result.mjs" deploy "$OUT/deploy.json"
if grep -q "! 有警告" "$OUT/last.log" && grep -q "○ 离线 · ✗ 失败 | connection refused" "$OUT/last.log" && grep -q "生产只读" "$OUT/last.log"; then
  echo "ok   发布摘要按枚举出状态符号，凭证用 displayName"
else
  echo "FAIL 发布摘要状态符号不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi
cat >"$OUT/deploy-old.json" <<'EOF'
{"ok": true, "data": {"deployStatus": "success", "versionName": "v1",
  "summary": {"credentials": [{"name": "mysql-prod", "label": "旧显示名"}]}}}
EOF
expect 0 "result deploy 兼容 1.4 的 label" node "$HERE/result.mjs" deploy "$OUT/deploy-old.json"
if grep -q "旧显示名" "$OUT/last.log"; then echo "ok   旧版凭证 label 仍能读"; else
  echo "FAIL 旧版凭证 label 没读到"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
fi

# 缓存：假 buildify 记下每次调用，按调用次数判断复用和过期
mkdir -p "$OUT/bin"
printf '#!/usr/bin/env bash\nexec node "%s" "$@"\n' "$FIX/fake-buildify.mjs" >"$OUT/bin/buildify"
chmod +x "$OUT/bin/buildify"
export FAKE_CLI_LOG="$OUT/cli.log"
calls() { : >"$FAKE_CLI_LOG"; PATH="$OUT/bin:$PATH" "$@" >"$OUT/last.log" 2>&1; wc -l <"$FAKE_CLI_LOG" | tr -d ' '; }
expect_calls() {
  local want="$1" name="$2" got
  shift 2
  got="$(calls "$@")"
  if [ "$got" = "$want" ]; then echo "ok   $name"; else
    echo "FAIL $name（调了 $got 次 buildify，期望 $want）"; sed 's/^/     /' "$FAKE_CLI_LOG" "$OUT/last.log"; failures=$((failures + 1))
  fi
}
CAT="$HERE/catalog.mjs"
expect_calls 2 "fetch 不写版本：nodes + schema" node "$CAT" fetch -b demo/pkg -n EchoNode
expect_calls 0 "1 小时内复用最新版本" node "$CAT" fetch -b demo/pkg -n EchoNode
node -e "const f='$OUT/cache/latest.json',fs=require('node:fs'),j=JSON.parse(fs.readFileSync(f));j['demo/pkg'].at-=2*3600e3;fs.writeFileSync(f,JSON.stringify(j))"
expect_calls 1 "最新版本过期只重查 nodes" node "$CAT" fetch -b demo/pkg -n EchoNode
expect_calls 2 "SNAPSHOT 首次拉取" node "$CAT" fetch -b demo/pkg@1.0.0-SNAPSHOT -n EchoNode
expect_calls 0 "SNAPSHOT 10 分钟内复用" node "$CAT" fetch -b demo/pkg@1.0.0-SNAPSHOT -n EchoNode
touch -t 202001010000 "$OUT/cache"/demo__pkg@1.0.0-SNAPSHOT.*
expect_calls 2 "SNAPSHOT 过期重拉" node "$CAT" fetch -b demo/pkg@1.0.0-SNAPSHOT -n EchoNode
expect_calls 0 "正式版本旧文件也复用" node "$CAT" fetch -b demo/pkg@2.0.0 -n EchoNode
expect_calls 2 "--refresh 重拉" node "$CAT" fetch -b demo/pkg@2.0.0 -n EchoNode --refresh

expect_calls 1 "doc 整份拉一次" node "$CAT" doc -b demo/pkg --node EchoNode
if grep -q "回显结尾" "$OUT/last.log" && ! grep -q "其他说明" "$OUT/last.log"; then echo "ok   doc --node 只出这一节、跳过代码块里的 #"; else
  echo "FAIL doc --node 切节不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect_calls 0 "doc 1 天内复用" node "$CAT" doc -b demo/pkg --section 硬规则
if grep -q "规则二" "$OUT/last.log" && ! grep -q "EchoNode" "$OUT/last.log"; then echo "ok   doc --section 出整节"; else
  echo "FAIL doc --section 切节不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect_calls 0 "doc 目录" node "$CAT" doc -b demo/pkg
if grep -q "回显（EchoNode · Echo）（" "$OUT/last.log" && ! grep -q "代码注释" "$OUT/last.log"; then echo "ok   doc 目录带行数、不含代码块"; else
  echo "FAIL doc 目录不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect_calls 0 "反引号标题的节点本地切出" node "$CAT" doc -b demo/pkg --node PlainNode
if grep -q "纯名称标题说明" "$OUT/last.log" && ! grep -q "流式说明" "$OUT/last.log"; then echo "ok   PlainNode 不误中 StreamPlainNode"; else
  echo "FAIL 反引号标题切节不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect_calls 1 "文档里没有的节点退回 --node" node "$CAT" doc -b demo/pkg --node MissingNode
if grep -q "没有 MissingNode 这一节" "$OUT/last.log"; then echo "ok   没有的节点给出提示"; else
  echo "FAIL 没有的节点没提示"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi

expect 0 "cache 查看" node "$CAT" cache
if grep -q "文档 1" "$OUT/last.log" && grep -q "最新版本 demo/pkg@2.0.0" "$OUT/last.log"; then echo "ok   cache 列出文件和最新版本"; else
  echo "FAIL cache 输出不对"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect 0 "cache --clear" node "$CAT" cache --clear
if [ -z "$(ls -A "$OUT/cache")" ]; then echo "ok   cache --clear 清空"; else echo "FAIL cache --clear 后还有文件"; failures=$((failures + 1)); fi

check_update() {
  local name="$1" fixture="$2" want="$3"
  local got
  got="$(node "$HERE/update-check.mjs" --url "file://$FIX/$fixture" | node -e "
const r=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
console.log([r.checked,r.updateAvailable,r.required,r.notes.length>0].join(','))")"
  if [ "$got" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name（$got，期望 $want）"; failures=$((failures + 1)); fi
}
check_update "update-check 有新版本" version-newer.json "url,true,false,true"
check_update "update-check 低于 minVersion" version-required.json "url,true,true,true"
check_update "update-check 取不到不报错" missing.json "failed,false,false,false"
expect 0 "本地安装、同版变更、备份隔离、入口冲突和防降级" node "$FIX/test-install.mjs" "$OUT"

# 校验节点只有 Success / Failure 的目录：400 接 Failure，不再给校验节点接 500
cp -R "$FIX/catalog" "$OUT/catalog2"
node - "$OUT/catalog2/buildify__core@1.0.0.ValidateNode.relations.json" <<'EOF'
const fs = require('node:fs')
const doc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
doc.data.schema = doc.data.schema.filter(item => item.name !== 'Invalid')
fs.writeFileSync(process.argv[2], JSON.stringify(doc))
EOF
cat >"$OUT/assert-two.cjs" <<'EOF'
const fs = require('node:fs')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const flow = read(process.argv[2])
const fail = message => { console.error(message); process.exit(1) }
const check = flow.nodes.find(node => node.data?.name === 'ValidateNode')
const status = node => node?.data?.parameters?.options?.responseStatusCode
const exits = flow.edges.filter(edge => edge.source === check.id)
  .map(edge => `${edge.data.relations.map(item => item.name).join('+')}:${status(flow.nodes.find(node => node.id === edge.target)) ?? 200}`).sort()
if (exits.join(',') !== 'Failure:400,Success:200') fail(`校验节点的出口接成了 ${exits.join(',')}`)
if (flow.nodes.some(node => status(node) === 500)) fail('多出一个没有来源的 500 应答')
if (process.argv[3]) {
  const old = read(process.argv[3])
  const bad = old.nodes.find(node => status(node) === 400)
  if (!flow.nodes.some(node => node.id === bad.id) || !old.nodes.some(node => node.id === check.id)) fail('校验或 400 应答换了 id')
}
EOF
expect 0 "两个出口：build 展开 http 宏" node "$HERE/build.mjs" "$FIX/http-spec.json" -o "$OUT/two-exit.json" --dir "$OUT/catalog2"
if grep -qE "^(WARNING|ERROR)" "$OUT/last.log"; then echo "FAIL 两个出口时不应有提示"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
expect 0 "两个出口：400 接 Failure" node "$OUT/assert-two.cjs" "$OUT/two-exit.json"
expect 0 "两个出口：check 对照目录" node "$HERE/check.mjs" "$OUT/two-exit.json" --catalog-dir "$OUT/catalog2"
expect 0 "旧底稿迁到两个出口" node "$HERE/build.mjs" "$OUT/http-edit.json" --base "$OUT/http.json" -o "$OUT/two-moved.json" --dir "$OUT/catalog2" --no-layout
expect 0 "迁移后 id 不变、没有多余应答" node "$OUT/assert-two.cjs" "$OUT/two-moved.json" "$OUT/http.json"
expect 0 "两个出口：再改一次" node "$HERE/build.mjs" "$OUT/http-edit.json" --base "$OUT/two-moved.json" -o "$OUT/two-again.json" --dir "$OUT/catalog2" --no-layout
expect 0 "再改一次仍不变" node "$OUT/assert-two.cjs" "$OUT/two-again.json" "$OUT/two-moved.json"

# JS 误用提示：循环和手写必填校验要提示，遍历数组、补默认值不提示
js_lint() {
  local name="$1" want="$2" got=""
  CODE="$3" node -e '
process.stdout.write(JSON.stringify({ nodes: [{ key: "a", bundle: "buildify/core", name: "JsFunctionNode", summary: "计算",
  parameters: { code: "// 入参：msg；出参：对象\n\n// --- 1. 处理 ---\n" + process.env.CODE } }], edges: [] }))' >"$OUT/js-lint.json"
  node "$HERE/build.mjs" "$OUT/js-lint.json" -o "$OUT/js-lint-out.json" --dir "$FIX/catalog" --no-layout >"$OUT/last.log" 2>&1
  if [ ! -s "$OUT/js-lint-out.json" ]; then got="没生成"; fi
  if grep -q "固定次数或 while 循环" "$OUT/last.log"; then got="${got}loop"; fi
  if grep -q "手写了入参必填校验" "$OUT/last.log"; then got="${got}required"; fi
  rm -f "$OUT/js-lint-out.json"
  if [ "$got" = "$want" ]; then echo "ok   JS 提示：$name"; else
    echo "FAIL JS 提示：${name}（得到 ${got:-无}，期望 ${want:-无}）"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
}
js_lint "固定次数循环" loop 'let sum = 0; for (let i = 1; i <= 100; i++) { sum += i } return { sum };'
js_lint "while 循环" loop 'let n = 0; while (n < 5) { n++ } return { n };'
js_lint "手写必填校验" required 'const body = msg.body; if (!body.name) { return { code: 400, message: "缺 name" } } return { name: body.name };'
js_lint "遍历数组不提示" "" 'let sum = 0; for (let i = 0; i < msg.items.length; i++) { sum += msg.items[i] } return { sum };'
js_lint "字符串里的 while 不提示" "" 'return { text: "while (x)" };'
js_lint "补默认值不提示" "" 'let size = msg.query.size; if (!size) { size = 20 } return { size };'

# 验收用例：假 buildify 沿画布走一遍，假服务器收 HTTP 请求
export FAKE_REQUEST="$OUT/request.json" FAKE_BASE_FILE="$OUT/base.txt"
node "$FIX/fake-worker.mjs" &
WORKER_PID=$!
disown "$WORKER_PID"
for _ in $(seq 50); do [ -s "$FAKE_BASE_FILE" ] && break; sleep 0.1; done
trial() { PATH="$OUT/bin:$PATH" node "$HERE/trial.mjs" "$@" -p prj_1 --worker wkr_1 --timeout 15; }
says() {
  if grep -qF "$1" "$OUT/last.log"; then echo "ok   输出「$1」"; else echo "FAIL 没有输出「$1」"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
}
runs() {
  local got
  got="$(grep -c 'workflow test-run' "$FAKE_CLI_LOG")"
  if [ "$got" = "$1" ]; then echo "ok   $2"; else echo "FAIL ${2}（试跑了 $got 次，期望 $1）"; failures=$((failures + 1)); fi
}
cat >"$OUT/timer.json" <<EOF
{"nodes":[
  {"key":"cron","bundle":"buildify/core","name":"SchedulerNode","summary":"每天8点","parameters":{"triggerType":"daily","triggerHours":8}},
  {"key":"a","bundle":"buildify/core","name":"JsFunctionNode","summary":"统计","parameters":{"code":"$JS"}},
  {"key":"b","bundle":"buildify/core","name":"JsFunctionNode","summary":"告警","parameters":{"code":"$JS"}}
],"edges":[["cron","a"],["a","b","Failure"]]}
EOF
expect 0 "定时流程画布" node "$HERE/build.mjs" "$OUT/timer.json" -o "$OUT/timer-flow.json" --dir "$FIX/catalog"
echo '[{"name":"统计出 3 条","expect":[{"node":"统计","exit":"Success","path":"count","value":3},{"node":"统计","path":"count","op":"gte","value":1}],"notRun":["告警"]}]' >"$OUT/timer-ok.json"
echo '[{"name":"统计出 5 条","expect":[{"node":"统计","path":"count","value":5}]},{"name":"走了告警","expect":[{"node":"告警","path":"count","value":3}]},{"name":"没告警","expect":[{"node":"统计","path":"error","op":"notExists"}],"notRun":["告警"]}]' >"$OUT/timer-bad.json"
echo '[{"name":"只有执行","expect":[{"node":"统计"}]}]' >"$OUT/timer-loose.json"
echo '[{"name":"写错了","request":{},"expect":[{"node":"不存在"},{"node":"统计","path":"count","op":"like","value":1}]}]' >"$OUT/timer-typo.json"
expect 0 "用例符合退出 0" trial "$OUT/timer-flow.json" --cases "$OUT/timer-ok.json"
says "验收: ✓ 统计出 3 条（1/1 符合）"
says "证据: ✓"
: >"$FAKE_CLI_LOG"
expect 3 "用例过松退出 3" trial "$OUT/timer-flow.json" --cases "$OUT/timer-loose.json"
says "至少一条 expect 要写 path"
runs 0 "用例过松时没有试跑"
: >"$FAKE_CLI_LOG"
expect 1 "用例不符合退出 1" trial "$OUT/timer-flow.json" --cases "$OUT/timer-bad.json"
says "证据: ✗ 统计 · count | 期望 count 等于 5 | 实际 3"
says "证据: ✗ 告警 · count"
says "验收: ✗ 统计出 5 条；✗ 走了告警；✓ 没告警（1/3 符合）"
runs 1 "非 HTTP 流程只试跑一次"
: >"$FAKE_CLI_LOG"
expect 3 "用例写错退出 3" trial "$OUT/timer-flow.json" --cases "$OUT/timer-typo.json"
says "画布里没有节点「不存在」"
says "不认识的 op like"
says "request 不生效"
runs 0 "用例写错时没有试跑"
expect 0 "不带用例照常试跑" trial "$OUT/timer-flow.json"
says "只确认能跑通"

cat >"$OUT/http-cases.json" <<'EOF'
[{"name":"查到订单","request":{"pathParams":{"id":"1001"}},
  "expect":[{"node":"返回结果","path":"output.statusCode","value":200},{"node":"返回结果","path":"output.body.id","value":"1001"}],
  "notRun":["参数错误"]},
 {"name":"编号不合法被拦下","request":{"pathParams":{"id":"abc"}},
  "expect":[{"node":"参数错误","path":"output.statusCode","value":400},{"node":"参数错误","path":"output.body.errors.0.field","value":"pathParams.id"}],
  "notRun":["返回结果"]}]
EOF
: >"$FAKE_CLI_LOG"
expect 0 "不传项目和服务器也能离线检查用例" node "$HERE/trial.mjs" "$OUT/two-exit.json" --cases "$OUT/http-cases.json" --check-only
expect 0 "业务路径和验收反例" node "$FIX/test-acceptance.mjs" "$OUT"
runs 0 "用例预检没有试跑"
expect 0 "HTTP 用例全部符合" trial "$OUT/two-exit.json" --cases "$OUT/http-cases.json"
says "验收: ✓ 查到订单；✓ 编号不合法被拦下（2/2 符合）"
says "output.statusCode"
if node -e "const a=require('$OUT/acceptance.json'); process.exit(a.cases?.length===2 && a.summary.passed===2?0:1)"; then
  echo "ok   acceptance.json 写入试跑证据"
else
  echo "FAIL acceptance.json 不对"; failures=$((failures + 1))
fi
runs 2 "用例已覆盖不合法请求时不再另发"
expect 0 "HTTP 试跑认 Failure 拦截" trial "$OUT/two-exit.json"
says "不合法请求: 已被校验节点拦下"
expect 0 "HTTP 试跑认 Invalid 拦截" trial "$OUT/http.json"
says "不合法请求: 已被校验节点拦下"
expect 0 "WebSocket 启动信号、失败和超时、事件回放、节点隔离、截断和旧 CLI" env PATH="$OUT/bin:$PATH" node "$FIX/test-debug.mjs" "$OUT"

# 新版 Webhook 把入站凭证放进分组：spec 仍写 jwtAuth，画布写到 parameters.jwt.jwtAuth
cp -R "$FIX/catalog" "$OUT/catalog3"
node - "$OUT/catalog3/buildify__core@1.0.0.WebhookTriggerNode.properties.json" <<'EOF'
const fs = require('node:fs')
const doc = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const props = doc.data.schema.properties
const take = name => {
  const index = props.findIndex(item => item.name === name)
  return props.splice(index, 1)[0]
}
const basic = take('httpBasicAuth')
const apiKey = take('apiKey')
const jwt = take('jwtAuth')
const at = props.findIndex(item => item.name === 'authType')
props.splice(at + 1, 0,
  { name: 'httpBasic', label: 'HTTP Basic', uiComponent: 'Fixed', displayOptions: { show: { authType: ['httpBasic'] } }, options: [basic] },
  { name: 'apiKeyAuth', label: 'API Key', uiComponent: 'Fixed', displayOptions: { show: { authType: ['apiKey'] } }, options: [apiKey] },
  { name: 'jwt', label: 'JWT', uiComponent: 'Fixed', displayOptions: { show: { authType: ['jwtAuth'] } }, options: [jwt] })
fs.writeFileSync(process.argv[2], JSON.stringify(doc))
EOF
expect 0 "分组凭证：catalog 仍列出 jwtAuth" node "$HERE/catalog.mjs" show -b buildify/core -n WebhookTriggerNode --dir "$OUT/catalog3"
if grep -q "jwtAuth → JwtAuth" "$OUT/last.log"; then echo "ok   分组里的 jwtAuth 仍算凭证槽"; else
  echo "FAIL 分组凭证没出现在摘要里"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1)); fi
cat >"$OUT/jwt-spec.json" <<'EOF'
{"nodes":[
  {"key":"api","http":{"method":"GET","path":"/me","auth":"jwtAuth","validate":[]},
    "credentials":{"jwtAuth":{"type":"JwtAuth","name":"测试JWT"}}},
  {"key":"reply","bundle":"buildify/core","name":"WebhookResponseNode","summary":"返回结果"}
],"edges":[["api","reply"]]}
EOF
expect 0 "分组凭证：build 绑定 jwtAuth" node "$HERE/build.mjs" "$OUT/jwt-spec.json" -o "$OUT/jwt-flow.json" --dir "$OUT/catalog3" --no-layout
if grep -qE "没有凭证槽|凭证槽 jwtAuth" "$OUT/last.log"; then
  echo "FAIL 分组凭证没绑上"; sed 's/^/     /' "$OUT/last.log"; failures=$((failures + 1))
else
  echo "ok   分组凭证没有未绑定提示"
fi
if node -e "
const flow=require('$OUT/jwt-flow.json');
const hook=flow.nodes.find(n=>n.data?.name==='WebhookTriggerNode');
const cred=hook.data.credentials?.jwtAuth;
const nested=hook.data.parameters?.jwt?.jwtAuth;
process.exit(cred?.name==='测试JWT' && nested?.name==='测试JWT' && !hook.data.parameters.jwtAuth ? 0 : 1)"; then
  echo "ok   凭证写进 credentials.jwtAuth 和 parameters.jwt.jwtAuth"
else
  echo "FAIL 分组凭证写入位置不对"; failures=$((failures + 1))
fi

if [ "$failures" -eq 0 ]; then echo "smoke: 全部通过"; else echo "smoke: $failures 项失败"; exit 1; fi
