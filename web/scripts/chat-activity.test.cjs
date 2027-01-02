const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const React = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? require(name));
  return exports;
}

const icon = name => function Icon(props) {
  return React.createElement("span", { "data-icon": name, "data-danger": props["data-danger"] });
};

const activityIcon = icon("ActivityIcon");
const commandIcon = icon("CommandIcon");
const plugIcon = icon("PlugIcon");
const tokenIcon = icon("TokenIcon");

const lucide = {
  Box: icon("Box"),
  AlertTriangle: icon("AlertTriangle"),
  BookOpen: icon("BookOpen"),
  ChevronRight: icon("ChevronRight"),
  FileEdit: icon("FileEdit"),
  FileText: icon("FileText"),
  Info: icon("Info"),
  ShieldCheck: icon("ShieldCheck"),
  ShieldX: icon("ShieldX"),
  Shrink: icon("Shrink"),
  Wrench: icon("Wrench"),
};

const css = new Proxy({}, { get: (_, key) => String(key) });
const cssModule = { __esModule: true, default: css };
const { chatText } = loadSource("text/chat.ts");
const { providerDisplayLabel } = loadSource("lib/model-display-label.ts", {
  "./antigravity-models": { antigravityModel: model => ({ id: model }) },
});

const { ChatActivity, describeLog, describeCadActivity, activityImages, activityTimeline } = loadSource("components/features/chat/activity/chat-activity.tsx", {
  "@/lib/task-block": loadSource("lib/task-block.ts"),
  "lucide-react": lucide,
  "@/components/icons/activity-icon": { ActivityIcon: activityIcon },
  "@/components/icons/command-icon": { CommandIcon: commandIcon },
  "@/components/icons/plug-icon": { PlugIcon: plugIcon },
  "@/components/icons/token-icon": { TokenIcon: tokenIcon },
  "@/lib/model-display-label": { providerDisplayLabel },
  "@/text/chat": { chatText },
  "../chat-message.module.css": cssModule,
});

const labelHtml = label => renderToStaticMarkup(React.createElement(React.Fragment, null, label));
const render = (logs, props = {}) => renderToStaticMarkup(React.createElement(ChatActivity, { logs, ...props }));

test("a restored long reply keeps each thumbnail beside its own commands", () => {
  const a = "🫖 Mẫu đầu tiên.\n\n", b = "Đoạn tiếp theo. ".repeat(300);
  const message = {content:a+b+"Kết luận", logs:["Command: render", "Đã tạo ảnh: a.png", "Đọc ảnh: b.png"],
    log_offsets:[a.length,a.length,a.length+b.length], files:[{path:"a.png"}]};
  const rows = activityTimeline(JSON.parse(JSON.stringify(message)), "");
  assert.deepEqual(rows.map(row => row.text), [a,b,"Kết luận"]);
  assert.deepEqual(rows.map(row => row.paths), [["a.png"],["b.png"],[]]);
  assert.match(render(rows[0].logs,{inline:true}), /Đã chạy 1 lệnh, Tạo 1 ảnh/);
  assert.equal(activityTimeline({...message, log_offsets:undefined},"")[0].text, message.content);
});

test("hidden task updates do not separate adjacent activities, visible text still does", () => {
  const board = "\n\n```mutis-tasks\n- [~] Tạo ảnh\n```\n\n";
  const content = board + "Ảnh tiếp theo";
  const logs = ["Token: 12", "Command: render", "Đã tạo ảnh: a.png", "Đã tạo ảnh: b.png"];
  const rows = activityTimeline({content, logs, log_offsets:[0, board.length, board.length, content.length], files:[]}, "");
  assert.deepEqual(rows.map(row => row.logs), [logs.slice(0,3), logs.slice(3)]);
  assert.deepEqual(rows.map(row => row.paths), [["a.png"], ["b.png"]]);
  assert.equal(rows[1].text, "Ảnh tiếp theo");
});

test("activity keeps task fences intact and preserves all logs", () => {
  const block = "```mutis-tasks\n- [~] Vẽ ảnh\n```";
  const rows = activityTimeline({content:block+"\n\nXong",logs:["Command: draw"],log_offsets:[15],files:[]}, "");
  assert.equal(rows[0].text,block);
  assert.deepEqual(rows[0].logs,["Command: draw"]);
  assert.equal(rows[1].text,"\n\nXong");
});

test("activity images include live previews and changed files once, excluding deleted and remote images", () => {
  const logs = ["Đã tạo ảnh: C:\\project\\tea pot.png", "Đọc ảnh: C:/project/tea pot.png",
    "Read file old.gif", "Read file https://example.org/private.jpg", "Command: echo fake.png"];
  assert.deepEqual(activityImages(logs, [], "C:/project"), ["tea pot.png", "old.gif"]);
  assert.deepEqual(activityImages(logs, [{path:"old.gif",status:"deleted"}, {path:"tea pot.png"},
    {path:"out/render.WEBP"}, {path:"notes.md"}], "C:/project"), ["tea pot.png", "out/render.WEBP"]);
});

test("MSCAD remains visible in collapsed Activity after streaming and adds one row without changing logs",()=>{
  const logs=Object.freeze(["Token: 10","Token: 20","chat-id · active"]);
  const turn={path:"private-drawing-path"};
  const show=(state,building=false,deleted=false)=>render(logs,{cad:describeCadActivity(state,building,deleted),groupCommands:true});
  assert.doesNotMatch(show(undefined),/MSCAD/);
  for(const [state,running,label] of [
    [turn,true,"Đang dựng mô hình"],
    [{...turn,looked:true},true,"Đang kiểm tra bản vẽ"],
    [turn,false,"Đã nhận lệnh vẽ"],
    [{...turn,saved:true},false,"Đã vẽ và lưu"],
    [{...turn,failed:true},false,"Chưa dựng được"],
    [{...turn,failed:true,text:"Bản nháp · Đã dựng 30/30 chi tiết. Toàn cụm · Đo được 334 × 414 × 170 mm, cần 320 × 400 × 170 mm."},false,"Đã dựng 30/30 · Sai kích thước"],
    [{...turn,failed:true,text:"Bản nháp · Đã dựng 12/12 chi tiết. Chưa đạt lắp ráp · Lưới lọc"},false,"Đã dựng 12/12 · Chưa đạt lắp ráp"],
    [{...turn,failed:true,text:"Bản nháp · Đã dựng 29/30 chi tiết. INVALID_SUPPORT"},false,"Chưa dựng được"],
    [{...turn,failed:true,stopped:"cancel"},false,"Đã dừng"]
  ]){
    const html=show(state,running);
    const summary=html.split("</summary>")[0];
    assert.match(summary,/Activity \(3\)/);
    assert.ok(summary.includes("<strong>MSCAD</strong> · "+label));
    assert.equal(summary.includes("data-running"),running);
    assert.equal(html.match(/class="activityEntry"/g).length,3);
    assert.doesNotMatch(html,/private-drawing-path/);
  }
  const failed={...turn,failed:true,text:"Thiếu Sketch"};
  assert.match(show(failed),/Thiếu Sketch/);
  assert.doesNotMatch(show(failed,true,true),/Thiếu Sketch|data-running/);
  assert.match(show(failed,true,true),/Đã xóa bản vẽ/);
  assert.match(render([],{cad:describeCadActivity(undefined,true,false)}),/Activity \(1\)/);
});

test("classifies worker-prefixed read, edit and command logs with distinct icons", () => {
  const read = describeLog("Deploy (DeepSeek): Đọc src/a.rs");
  const edit = describeLog("Deploy (DeepSeek): Sửa a.rs");
  const command = describeLog("Deploy (DeepSeek): Lệnh: npm test");

  assert.equal(read.Icon, lucide.FileText);
  assert.equal(read.label, "DeepSeek: Đọc src/a.rs");
  assert.equal(edit.Icon, lucide.FileEdit);
  assert.equal(edit.label, "DeepSeek: Sửa a.rs");
  assert.equal(command.Icon, commandIcon);
  assert.equal(command.command, "npm test");
  assert.equal(labelHtml(command.label), "DeepSeek: Ran <code>npm test</code>");

  assert.notEqual(read.Icon, edit.Icon);
  assert.notEqual(read.Icon, command.Icon);
  assert.notEqual(edit.Icon, command.Icon);
  assert.notEqual(read.Icon, lucide.Info);
  assert.notEqual(edit.Icon, lucide.Info);
  assert.notEqual(command.Icon, lucide.Info);

  const workerTwoRead = describeLog("Worker 2: Đọc src/a.rs");
  const workerTwoEdit = describeLog("Worker 2: Sửa a.rs");
  const workerTwoCommand = describeLog("Worker 2: Lệnh: npm test");
  assert.equal(workerTwoRead.Icon, lucide.FileText);
  assert.equal(workerTwoRead.label, "Worker 2: Đọc src/a.rs");
  assert.equal(workerTwoEdit.Icon, lucide.FileEdit);
  assert.equal(workerTwoEdit.label, "Worker 2: Sửa a.rs");
  assert.equal(workerTwoCommand.Icon, commandIcon);
  assert.equal(workerTwoCommand.command, "npm test");
  assert.equal(labelHtml(workerTwoCommand.label), "Worker 2: Ran <code>npm test</code>");
});

test("keeps unprefixed commands, Windows paths and status lines", () => {
  const command = describeLog("Lệnh: npm test");
  assert.equal(command.Icon, commandIcon);
  assert.equal(command.command, "npm test");
  assert.equal(labelHtml(command.label), "Ran <code>npm test</code>");

  const commandWithReadText = describeLog("Lệnh: Đọc file");
  assert.equal(commandWithReadText.Icon, commandIcon);
  assert.equal(commandWithReadText.command, "Đọc file");
  assert.equal(labelHtml(commandWithReadText.label), "Ran <code>Đọc file</code>");

  const readPath = describeLog("Đọc C:\\Users\\a.txt");
  assert.equal(readPath.Icon, lucide.FileText);
  assert.equal(readPath.label, "Đọc C:\\Users\\a.txt");

  const editPath = describeLog("Sửa C:\\Users\\a.txt");
  assert.equal(editPath.Icon, lucide.FileEdit);
  assert.equal(editPath.label, "Sửa C:\\Users\\a.txt");

  const barePath = describeLog("C:\\Users\\a.txt");
  assert.equal(barePath.Icon, lucide.Info);
  assert.equal(barePath.label, "C:\\Users\\a.txt");

  const driveRelative = describeLog("C: Đọc file");
  assert.equal(driveRelative.Icon, lucide.Info);
  assert.equal(driveRelative.label, "C: Đọc file");

  const keepSession = describeLog("Giữ phiên DeepSeek: 3 tin cũ");
  assert.equal(keepSession.Icon, lucide.Info);
  const step = describeLog("Bước 1/8: phản hồi sau 2s");
  assert.equal(step.Icon, lucide.Info);

  const workerKeepSession = describeLog("Deploy (DeepSeek): Giữ phiên DeepSeek: 3 tin cũ");
  assert.equal(workerKeepSession.Icon, lucide.Info);
  assert.equal(workerKeepSession.label, "DeepSeek: Giữ phiên DeepSeek: 3 tin cũ");
  const workerStep = describeLog("Deploy (DeepSeek): Bước 1/8: phản hồi sau 2s");
  assert.equal(workerStep.Icon, lucide.Info);
  assert.equal(workerStep.label, "DeepSeek: Bước 1/8: phản hồi sau 2s");
});

test("keeps warnings and errors at the warning level", () => {
  const warning = describeLog("Deploy (DeepSeek): Cảnh báo: chậm");
  assert.equal(warning.Icon, lucide.AlertTriangle);
  assert.equal(warning.label, "DeepSeek: Cảnh báo: chậm");

  const error = describeLog("Deploy (DeepSeek): error: hỏng");
  assert.equal(error.Icon, lucide.AlertTriangle);
  assert.equal(error.danger, true);
  assert.equal(error.label, "DeepSeek: error: hỏng");

  const mcpFailure = describeLog("Deploy (DeepSeek): MCP foo không dùng được");
  assert.equal(mcpFailure.Icon, lucide.AlertTriangle);
  assert.equal(mcpFailure.danger, true);

  const warningWithEditText = describeLog("Deploy (DeepSeek): Cảnh báo: Sửa a.rs");
  assert.equal(warningWithEditText.Icon, lucide.AlertTriangle);
  const errorWithEditText = describeLog("Deploy (DeepSeek): error: Sửa a.rs");
  assert.equal(errorWithEditText.Icon, lucide.AlertTriangle);
  assert.equal(errorWithEditText.danger, true);
});

test("prefers explicit worker actions over keyword matches inside paths", () => {
  const editWithRefuse = describeLog("Deploy (DeepSeek): Sửa ghi-chú từ chối.md");
  assert.equal(editWithRefuse.Icon, lucide.FileEdit);
  assert.equal(editWithRefuse.label, "DeepSeek: Sửa ghi-chú từ chối.md");

  const readWithCompact = describeLog("Deploy (DeepSeek): Đọc nén ngữ cảnh.md");
  assert.equal(readWithCompact.Icon, lucide.FileText);
  assert.equal(readWithCompact.label, "DeepSeek: Đọc nén ngữ cảnh.md");

  const workerTwoEditWithRefuse = describeLog("Worker 2: Sửa ghi-chú từ chối.md");
  assert.equal(workerTwoEditWithRefuse.Icon, lucide.FileEdit);
  assert.equal(workerTwoEditWithRefuse.label, "Worker 2: Sửa ghi-chú từ chối.md");

  const html = render(["Deploy (DeepSeek): Sửa ghi-chú từ chối.md"]);
  assert.match(html, /data-icon="FileEdit"/);
  assert.match(html, /<pre[^>]*>Deploy \(DeepSeek\): Sửa ghi-chú từ chối\.md<\/pre>/);
});

test("shortens the source name in coordinator assignment labels", () => {
  const assign = describeLog("Giao Deploy (DeepSeek): Sửa lỗi đăng nhập (lần 1/3)");
  assert.equal(assign.Icon, lucide.Info);
  assert.equal(assign.label, "Giao DeepSeek: Sửa lỗi đăng nhập (lần 1/3)");

  const workerTwoAssign = describeLog("Giao Worker 2: Sửa lỗi (lần 1/3)");
  assert.equal(workerTwoAssign.Icon, lucide.Info);
  assert.equal(workerTwoAssign.label, "Giao Worker 2: Sửa lỗi (lần 1/3)");

  const html = render(["Giao Deploy (DeepSeek): Sửa lỗi đăng nhập (lần 1/3)"]);
  assert.match(html, /Giao DeepSeek: Sửa lỗi đăng nhập \(lần 1\/3\)/);
  assert.match(html, /<pre[^>]*>Giao Deploy \(DeepSeek\): Sửa lỗi đăng nhập \(lần 1\/3\)<\/pre>/);
  assert.match(html, /data-icon="Info"/);
});

test("renders the shortened worker label and keeps the original log in details", () => {
  const html = render([
    "Deploy (DeepSeek): Đọc src/a.rs",
    "Worker 2: Sửa a.rs",
    "Deploy (DeepSeek): Lệnh: npm test",
  ]);
  assert.match(html, /DeepSeek: Đọc src\/a\.rs/);
  assert.match(html, /Worker 2: Sửa a\.rs/);
  assert.match(html, /DeepSeek: Ran <code>npm test<\/code>/);
  assert.match(html, /<pre[^>]*>Deploy \(DeepSeek\): Đọc src\/a\.rs<\/pre>/);
  assert.match(html, /data-icon="FileText"/);
  assert.match(html, /data-icon="FileEdit"/);
  assert.match(html, /data-icon="CommandIcon"/);
});

test("groups token logs and keeps the activity details toggle", () => {
  const html = render(["Token: vào 10, ra 2", "Token: vào 20, ra 3"]);
  assert.match(html, /2 lần gọi/);
  assert.match(html, /Token: vào 10, ra 2\nToken: vào 20, ra 3/);
  assert.match(html, /data-icon="TokenIcon"/);
  assert.match(html, /<details class="activity">/);
  assert.match(html, /<details class="activityEntry">/);
});

test("groups adjacent command rows in a closed group with count, order and original logs", () => {
  const html = render([
    "Command: npm test",
    "Worker 2: Lệnh: npm run build",
    "Deploy (DeepSeek): Bash: cargo test",
  ], { groupCommands: true });

  assert.match(html, /Activity \(3\)/);
  assert.match(html, /<details class="activityEntry"><summary class="activitySummary"><span data-icon="CommandIcon"><\/span><span class="activityLabel">Đã chạy 3 lệnh<\/span>/);
  assert.match(html, /class="activityCommandGroupItems"/);
  assert.match(html, /Ran <code>npm test<\/code>/);
  assert.match(html, /Worker 2: Ran <code>npm run build<\/code>/);
  assert.match(html, /DeepSeek: Ran <code>cargo test<\/code>/);

  const first = html.indexOf('<pre class="logs">Command: npm test</pre>');
  const second = html.indexOf('<pre class="logs">Worker 2: Lệnh: npm run build</pre>');
  const third = html.indexOf('<pre class="logs">Deploy (DeepSeek): Bash: cargo test</pre>');
  assert.ok(first >= 0 && second > first && third > second);
});

test("keeps a single command row outside a group", () => {
  const html = render(["Command: npm test"], { groupCommands: true });

  assert.match(html, /Activity \(1\)/);
  assert.doesNotMatch(html, /Đã chạy/);
  assert.doesNotMatch(html, /activityCommandGroupItems/);
  assert.match(html, /Ran <code>npm test<\/code>/);
  assert.match(html, /<pre class="logs">Command: npm test<\/pre>/);
});

test("breaks command groups on warnings, errors and running tool rows", () => {
  const html = render([
    "Command: first",
    "Command: second",
    "Deploy (DeepSeek): Cảnh báo: chậm",
    "Command: third",
    "Command: fourth",
    "Deploy (DeepSeek): error: hỏng",
    "Command: fifth",
    "Command: sixth",
    "Công cụ: run_command",
    "Command: seventh",
    "Command: eighth",
  ], { groupCommands: true });

  assert.equal(html.match(/Đã chạy 2 lệnh/g)?.length, 4);
  const firstGroup = html.indexOf("Đã chạy 2 lệnh");
  const warning = html.indexOf("DeepSeek: Cảnh báo: chậm");
  const secondGroup = html.indexOf("Đã chạy 2 lệnh", firstGroup + 1);
  const error = html.indexOf("DeepSeek: error: hỏng");
  const thirdGroup = html.indexOf("Đã chạy 2 lệnh", secondGroup + 1);
  const tool = html.indexOf("Công cụ: run_command");
  const fourthGroup = html.indexOf("Đã chạy 2 lệnh", thirdGroup + 1);
  assert.ok(firstGroup >= 0 && warning > firstGroup && secondGroup > warning);
  assert.ok(error > secondGroup && thirdGroup > error);
  assert.ok(tool > thirdGroup && fourthGroup > tool);
  assert.match(html, /<pre class="logs">Deploy \(DeepSeek\): Cảnh báo: chậm<\/pre>/);
  assert.match(html, /<pre class="logs">Deploy \(DeepSeek\): error: hỏng<\/pre>/);
  assert.match(html, /<pre class="logs">Công cụ: run_command<\/pre>/);
});

test("does not group free-form Ran logs or skill-priority command logs", () => {
  const html = render([
    "Command: first",
    "Command: second",
    "Ran into a problem",
    "Command: third",
    "Command: fourth",
    "Command: cat ai-hub/skills/foo/SKILL.md",
    "Command: fifth",
    "Command: sixth",
  ], { groupCommands: true });

  assert.equal(html.match(/Đã chạy 2 lệnh/g)?.length, 3);
  const firstGroup = html.indexOf("Đã chạy 2 lệnh");
  const freeRan = html.indexOf("Ran into a problem");
  const secondGroup = html.indexOf("Đã chạy 2 lệnh", firstGroup + 1);
  const skill = html.indexOf('<pre class="logs">Command: cat ai-hub/skills/foo/SKILL.md</pre>');
  const thirdGroup = html.indexOf("Đã chạy 2 lệnh", secondGroup + 1);
  assert.ok(firstGroup >= 0 && freeRan > firstGroup && secondGroup > freeRan);
  assert.ok(skill > secondGroup && thirdGroup > skill);
  assert.match(html, /<pre class="logs">Ran into a problem<\/pre>/);
  assert.match(html, /<pre class="logs">Command: cat ai-hub\/skills\/foo\/SKILL\.md<\/pre>/);
});

test("recognizes server-injected CAD skill logs and self-loaded cad-skills files", () => {
  const injected = "Skill CAD: cad-assemblies, cad-3d-printing, cad-design-workflow, cad-mutis-commands, cad-parametric, cad-geometry-check";
  const selfLoaded = "Read file C:\\Users\\me\\AppData\\Roaming\\ai-hub\\cad-skills\\cad-tolerances\\SKILL.md";
  const html = render([injected, selfLoaded]);
  assert.match(html, /data-icon="BookOpen"/);
  assert.match(html, /Dùng skill <strong>cad-assemblies, cad-3d-printing \+5<\/strong>/);
  assert.match(html, /Dùng skill <strong>cad-tolerances<\/strong>/);
  assert.doesNotMatch(html, /Skill CAD: Dùng skill/);
});

test("keeps the default checker mode ungrouped", () => {
  const html = render(["Command: first", "Command: second"]);

  assert.doesNotMatch(html, /Đã chạy/);
  assert.doesNotMatch(html, /activityCommandGroupItems/);
  assert.equal(html.match(/<details class="activityEntry">/g)?.length, 2);
  assert.match(html, /Ran <code>first<\/code>/);
  assert.match(html, /Ran <code>second<\/code>/);
  assert.match(html, /<pre class="logs">Command: first<\/pre>/);
  assert.match(html, /<pre class="logs">Command: second<\/pre>/);
});
