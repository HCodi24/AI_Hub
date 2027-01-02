const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? require(name));
  return exports;
}

test("copy to another chat keeps five images in order and plain text cannot revive them", async () => {
  const source = fs.readFileSync(path.join(__dirname, "../src/lib/message-clipboard.ts"), "utf8");
  const api = {};
  let clipboard;
  const browser = { clipboard: { write: async ([item]) => { clipboard = await item["text/html"]; } } };
  const document = { createElement: () => ({ get outerHTML() { return `<div id="${this.id}"></div>`; } }) };
  const images = Array.from({ length: 5 }, (_, i) => ({ name: i + ".jpg", src: "/" + i }));
  const text = "https://example.com/?a=1&b=2\nVẽ hộp";
  class Item {
    constructor(data) { Object.assign(this, data); browser.plain = data["text/plain"]; }
  }
  const fetch = async url => new Response(url, { headers: { "Content-Type": "image/jpeg" } });
  new Function("exports", "navigator", "document", "ClipboardItem", "fetch",
    ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 })
  )(api, browser, document, Item, fetch);
  await api.copyWithImages(text, images);
  const html = await clipboard.text();
  assert.equal(await browser.plain.text(), text);
  const files = api.pastedImages({ getData: type => type === "text/html" ? html : text });
  assert.deepEqual(files.map(file => file.name), images.map(image => image.name));
  assert.deepEqual(await Promise.all(files.map(file => file.text())), images.map(image => image.src));
  assert.equal(api.pastedImages({ getData: () => "" }), undefined);
  await api.copyWithImages("", images.slice(0, 2));
  assert.equal(api.pastedImages({ getData: () => html }), undefined);
  const next = await clipboard.text();
  assert.equal(api.pastedImages({ getData: () => next }).length, 2);
});

const drafts = loadSource("lib/composer-draft.ts");
const recentFolders = loadSource("lib/recent-folders.ts");
const { readComposerDraft, writeComposerDraft, replaceComposerDraft } = drafts;
const schema = loadSource("schema/chat.schema.ts", { "@/constants/chat": loadSource("constants/chat.ts") });
const text = loadSource("text/chat.ts");
const aiCad = loadSource("lib/cad/ai-cad.ts");
const storeModule = loadSource("components/features/chat/chat-store.ts", {
  "@/lib/cad/ai-cad": aiCad,
  "@/schema/chat.schema": schema,
  "@/text/chat": text,
  "@/lib/composer-draft": drafts,
  "@/lib/recent-folders": recentFolders,
  "../preview/preview-file-store": { clearChatPreview() {}, openReplyPreview() {}, saveDraftPreview() {} },
});
const { canChangeDraftFolder, chatStoreFor, failedTurnIndex, forgetActiveChat, useChatStore, trackRunningChat, releaseRunningChat, restoreRunningChat } = storeModule;

function memoryStorage() {
  const values = new Map();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

globalThis.localStorage = memoryStorage();
globalThis.sessionStorage = memoryStorage();

test("drafts follow chat selection and survive an attachment's temporary ID", () => {
  const store = useChatStore.getState;
  const record = id => schema.ChatRecordSchema.parse({ id, title: "", folder: "", updated_at: 0, provider_id: "", model: "", messages: [] });
  const first = record("00000000-0000-4000-8000-000000000001");
  const second = record("00000000-0000-4000-8000-000000000002");

  store().setDraftText("Bản nháp mới\n");
  useChatStore.setState({ id: first.id });
  store().setDraftText("Bản nháp mới có đính kèm");
  assert.equal(readComposerDraft(""), "Bản nháp mới có đính kèm");
  assert.equal(readComposerDraft(first.id), "");

  trackRunningChat(first.id);
  assert.equal(readComposerDraft(""), "");
  assert.equal(readComposerDraft(first.id), "Bản nháp mới có đính kèm");

  store().load(second);
  assert.equal(store().draftText, "");
  store().setDraftText("Bản nháp khác");
  assert.equal(restoreRunningChat(first.id), true);
  assert.equal(store().draftText, "Bản nháp mới có đính kèm");
  releaseRunningChat(first.id, "finished");
  store().reset();
  assert.equal(store().draftText, "");
  store().load(second);
  assert.equal(store().draftText, "Bản nháp khác");
});

test("marks background runs as finished until the chat opens or is removed", () => {
  const store = useChatStore.getState;
  const record = id => schema.ChatRecordSchema.parse({ id, title: "", folder: "", updated_at: 0, provider_id: "", model: "", messages: [] });
  const first = record("00000000-0000-4000-8000-000000000011");
  const second = record("00000000-0000-4000-8000-000000000012");
  const viewed = record("00000000-0000-4000-8000-000000000013");

  store().load(first);
  store().begin("First request");
  trackRunningChat(first.id);
  store().load(second);
  store().begin("Second request");
  trackRunningChat(second.id);
  store().load(viewed);

  chatStoreFor(first.id).getState().finish();
  assert.deepEqual(store().unseenChatOutcomes, []);
  releaseRunningChat(first.id, "finished");
  releaseRunningChat(first.id, "failed");
  assert.deepEqual(store().unseenChatOutcomes, [{ id: first.id, outcome: "finished" }]);
  assert.deepEqual(store().runningChats.map(chat => chat.id), [second.id]);
  chatStoreFor(second.id).getState().finish("Request failed");
  releaseRunningChat(second.id, "failed");
  assert.deepEqual(store().unseenChatOutcomes, [
    { id: first.id, outcome: "finished" },
    { id: second.id, outcome: "failed" },
  ]);

  store().load(first);
  assert.deepEqual(store().unseenChatOutcomes, [{ id: second.id, outcome: "failed" }]);
  forgetActiveChat(second.id);
  assert.deepEqual(store().unseenChatOutcomes, []);

  store().begin("Visible request");
  trackRunningChat(first.id);
  store().finish();
  releaseRunningChat(first.id, "finished");
  assert.deepEqual(store().unseenChatOutcomes, []);
  assert.deepEqual(store().runningChats, []);

  store().begin("Stopped request");
  trackRunningChat(first.id);
  store().load(viewed);
  chatStoreFor(first.id).getState().finish(text.chatText.stopped);
  releaseRunningChat(first.id, "stopped");
  assert.deepEqual(store().unseenChatOutcomes, []);
});

test("clears submitted text without removing a newer draft", () => {
  const id = "submitted";
  writeComposerDraft(id, "Tiếng Việt\n  ");
  assert.equal(replaceComposerDraft(id, "Tiếng Việt\n  ", ""), true);
  assert.equal(readComposerDraft(id), "");
  writeComposerDraft(id, "Chỉnh sửa ở tab khác");
  assert.equal(replaceComposerDraft(id, "", "Tin gửi thất bại"), false);
  assert.equal(readComposerDraft(id), "Chỉnh sửa ở tab khác");
});

test("a folder choice applies only to the draft that opened the picker", () => {
  const store = useChatStore.getState;
  store().reset();
  const selection = store().selection;
  store().setDraftText("Tin nhắn đang soạn");
  useChatStore.setState({ id: "00000000-0000-4000-8000-000000000003" });
  assert.equal(canChangeDraftFolder(store()), true);
  store().setDraftFolder("C:\\GitHub\\NewProject", selection);
  assert.equal(store().settings.folder, "C:\\GitHub\\NewProject");
  assert.equal(recentFolders.readRecentFolders([])[0], "C:\\GitHub\\NewProject");
  assert.equal(store().draftText, "Tin nhắn đang soạn");
  useChatStore.setState({ initialized: false });
  store().initialize("C:\\GitHub\\DefaultProject", "provider", "model");
  assert.equal(store().settings.folder, "C:\\GitHub\\NewProject");

  store().begin("Tin nhắn đã gửi");
  assert.equal(canChangeDraftFolder(store()), false);
  store().finish();
  assert.equal(canChangeDraftFolder(store()), false);
  store().setDraftFolder("C:\\GitHub\\WrongProject", selection);
  assert.equal(store().settings.folder, "C:\\GitHub\\NewProject");
  assert.ok(!recentFolders.readRecentFolders([]).includes("C:\\GitHub\\WrongProject"));

  store().reset();
  assert.equal(canChangeDraftFolder(store()), true);
  store().setDraftFolder("C:\\GitHub\\WrongProject", selection);
  assert.equal(store().settings.folder, "C:\\GitHub\\NewProject");
  store().configure({ dev_chat: true });
  assert.equal(canChangeDraftFolder(store()), false);
});

test("shows three unique recent folders and fills remaining slots from chat history", () => {
  const storage = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    const { readRecentFolders, rememberRecentFolder } = recentFolders;
    rememberRecentFolder("C:\\Work\\Portal");
    assert.deepEqual(readRecentFolders(["c:/work/portal/", "C:/Reports", "", "/srv/web", "/srv/older"]),
      ["C:\\Work\\Portal", "C:/Reports", "/srv/web"]);
    rememberRecentFolder("C:/Reports");
    rememberRecentFolder("/srv/web");
    rememberRecentFolder("c:/work/PORTAL/");
    rememberRecentFolder("/srv/current");
    assert.deepEqual(readRecentFolders([]), ["/srv/current", "c:/work/PORTAL/", "/srv/web"]);
  } finally {
    globalThis.localStorage = storage;
  }
});

test("keeps draft text in memory when storage is blocked", () => {
  const storage = globalThis.localStorage;
  try {
    globalThis.localStorage = { setItem() { throw new Error("Quota exceeded"); } };
    writeComposerDraft("offline", "Chữ đang soạn");
    assert.equal(readComposerDraft("offline"), "Chữ đang soạn");
  } finally {
    globalThis.localStorage = storage;
  }
});

test("retries only the latest failed turn in the same chat with its original attachments", async () => {
  const id = "00000000-0000-4000-8000-000000000004";
  const record = schema.ChatRecordSchema.parse({
    id, title: "Retry", folder: "", updated_at: 0, provider_id: "codex", model: "model",
    messages: [
      { role: "user", content: "Older message" },
      { role: "assistant", content: "", error: "Older failure" },
      { role: "user", content: "Original text\n", attachments: [{ id: "image", mime: "image/png", name: "photo.png" }] },
      { role: "assistant", content: "Partial reply" },
      { role: "assistant", content: "", error: "account/read" },
    ],
  });
  const calls = [];
  let reply;
  const noop = () => {};
  const preview = loadSource("components/features/preview/preview-file-store.ts");
  const path = preview.cadDraftPath(id, crypto.randomUUID());
  preview.openCadFile(id, {path, name:"QA", project:{current:{parts:[]}}});
  preview.forgetCadDrawing(path);
  assert.equal(preview.activeCad(id), undefined);
  const { useChat } = loadSource("components/features/chat/use-chat.ts", {
    react: { useRef: current => ({ current }) },
    "@tanstack/react-query": { useQuery: () => ({}), useQueryClient: () => ({ invalidateQueries: noop }) },
    "@/lib/agent-source": {},
    "@/lib/chat-questions": { parseChatQuestions: () => ({ questions: [] }) },
    "./desktop-grant-card/parse-desktop-grant": { parseDesktopGrant: () => ({ kind: "none" }) },
    "@/lib/chat-sound": { playChatSound: noop },
    "@/lib/desktop-attention": { desktopAttention: noop },
    "@/lib/composer-draft": drafts,
    "@/apis/chat.api": { chatApi: { stop:async()=>{}, send: (body, _signal, event) => {
      calls.push(body);
      return new Promise(resolve => { reply = (type, data) => { event(type, data); resolve(); }; });
    } } },
    "@/apis/config.api": {}, "@/lib/http": {}, "./chat-store": storeModule,
    "../preview/preview-file-store": preview, "@/text/chat": text, "@/apis/mutis.api": {}, "./card-actions": {cancelActiveCard:()=>false},
    "../preview/cad/cad-session": { cadIntent: async (_id,_file,text) => ({
      action:text.includes("bản vẽ mới")?"new":text.endsWith("?")?"context":text.includes("phần tròn")?"edit":"chat",context:{pending:false}
    }) }, "@/lib/cad/spacesift": { spaceMode: () => "off" },
    "@/lib/cad/mscad": { start: current => ({ current, past: [], future: [] }) },
    "@/lib/cad/ai-cad": aiCad, "@/lib/preview-selection": {splitPreviewSelectionText:text=>({text,selections:[]})}, "@/components/toast/toast": {},
    "./card-store": { useCardStore: { getState: () => ({ running: null }) } },
    "@/components/features/settings/pet/companion/companion-store": { companionReact: noop, setCompanionMode: noop, useCompanion: { getState: () => ({ mode: null }) } },
  });
  const store = useChatStore.getState;
  store().load(record);
  store().setDraftText("Keep draft");
  const { retryTurn, send, stop } = useChat();
  assert.equal(failedTurnIndex(store()), 2);
  assert.equal(retryTurn(id, 0), undefined);
  assert.equal(retryTurn("other-chat", 2), undefined);

  const first = retryTurn(id, 2);
  await Promise.resolve(); // The retry checks the active CAD session before starting.
  assert.equal(store().retryingIndex, 2);
  assert.equal(retryTurn(id, 2), undefined);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].chat_id, id);
  assert.deepEqual(calls[0].messages, record.messages.slice(0, 3));
  store().enqueue({ text: "Queued draft", attachments: [] });
  reply("error", { text: "Still failing" });
  await first;
  assert.equal(failedTurnIndex(store()), 2);
  assert.equal(calls.length, 1);
  assert.equal(store().queue.length, 1);
  store().clearQueue();

  const second = retryTurn(id, 2);
  await Promise.resolve();
  reply("delta", { text: "Success" });
  await second;
  assert.equal(store().messages.length, 4);
  assert.equal(store().messages.at(-1).content, "Success");
  assert.equal(store().retryingIndex, null);
  assert.equal(failedTurnIndex(store()), -1);
  assert.equal(retryTurn(id, 2), undefined);
  assert.equal(store().draftText, "Keep draft");
  const signal = 'MUTIS_DRAW: Đèn USB 60 mm\n< memory>{"title":"USB"}';
  const lamp = { ...record.messages[2], content: "Vẽ đèn này" };
  const interrupted = { ...record, messages: [lamp, { role:"assistant", content:signal }] };
  store().load(interrupted);
  assert.equal(failedTurnIndex(store()), 0);
  assert.equal(calls.length, 2, "loading an old signal must not send it");
  store().load({ ...record, messages: [] });
  const drawing = send(lamp.content, true, lamp.attachments);
  await Promise.resolve();
  reply("delta", { text:signal });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 4);
  assert.equal(store().drawingBrief, "Đèn USB 60 mm");
  assert.equal(store().streaming, true);
  assert.match(calls.at(-1).messages.at(-1).content, /Drawing brief: Đèn USB 60 mm/);
  reply("delta", { text:signal });
  await drawing;
  assert.equal(calls.length, 4, "repeated signal must not start another run");
  assert.match(store().messages.at(-1).error, /Không thể bắt đầu dựng hình/);
  assert.equal(failedTurnIndex(store()), 0);
  const rebuild = retryTurn(id, 0);
  assert.equal(retryTurn(id, 0), undefined);
  assert.equal(calls.length, 5);
  const request = calls.at(-1).messages.at(-1);
  assert.deepEqual(request.attachments, lamp.attachments);
  assert.match(request.content, /Drawing brief: Đèn USB 60 mm/);
  const marker = request.content.match(/CAD_[\da-f-]{36}/)[0];
  // Broken JSON is sent back once by itself; a second broken reply stops there.
  const broken = content => content.match(/CAD_[\da-f-]{36}/)[0]+'\n{"op":"plate","length":[60]+""}';
  reply("delta", { text:broken(request.content) });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 6);
  const resent = calls.at(-1).messages.at(-1);
  assert.deepEqual(resent.attachments, lamp.attachments);
  assert.match(resent.content, /Drawing brief: Đèn USB 60 mm[^]*fixing only the syntax[^]*\[60\]\+""/);
  assert.equal(aiCad.cadRepairNote(resent.content), "sửa bản vẽ: lệnh sai cú pháp JSON");
  assert.equal(aiCad.cadChatText(resent.content, true, false), lamp.content);
  reply("delta", { text:broken(resent.content) });
  await rebuild;
  assert.equal(calls.length, 6);
  assert.match(store().messages.at(-1).error, /sai định dạng/);
  const again = retryTurn(id, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(calls.at(-1).messages.at(-1).content, /fixing only the syntax/);
  reply("delta", { text:calls.at(-1).messages.at(-1).content.match(/CAD_[\da-f-]{36}/)[0]+'\n{"op":"plate","length":60,"width":60,"thickness":10}' });
  await again;
  assert.equal(store().drawingBrief, undefined);
  assert.equal(failedTurnIndex(store()), -1);
  assert.equal(preview.activeCad(id).cadDraft.request, "Đèn USB 60 mm");
  const lampPath=preview.activeCad(id).path;
  const base={name:"Đèn",parts:["Thân","Viền","Mặt","Dây"].map(name=>({name,id:crypto.randomUUID()}))};
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  preview.updateCadFile(id,lampPath,{project:{current:base},sessionRevision:crypto.randomUUID(),cadDraft:undefined});
  const view=preview.previewStoreFor(id).getState;
  view().setOpen(false);
  const question=send("phần tròn này đường kính bao nhiêu?",true);
  await tick();
  assert.equal(view().editingCadPath,undefined);
  assert.equal(view().open,false);
  reply("delta",{text:"60 mm"});
  await question;
  const cancelled=send("sửa phần tròn",true);
  await tick();
  assert.equal(view().editingCadPath,lampPath);
  assert.equal(view().open,true);
  await stop();
  reply("error",{text:"stopped"});
  await cancelled;
  assert.equal(view().editingCadPath,undefined);
  assert.equal(preview.activeCad(id).project.current,base);
  const late=send("vẽ thêm hộp cho phần tròn này",true);
  await tick();
  const countBeforeSwitch=calls.length;
  preview.previewStoreFor(id).getState().setActive("other");
  reply("delta",{text:"MUTIS_DRAW: Hộp bao đèn"});
  await late;
  assert.equal(view().editingCadPath,undefined);
  assert.equal(calls.length,countBeforeSwitch);
  assert.match(store().messages.at(-1).error,/Đã đổi bản vẽ/);
  preview.previewStoreFor(id).getState().setActive(lampPath);
  assert.equal(preview.activeCad(id).cadDraft,undefined);
  for(const text of ["thiết kế một box hình vuông và phần tròn này là đèn chiếu từ dưới lên","bao bên ngoài nó","tạo bản vẽ mới"]){
    preview.updateCadFile(id,lampPath,{project:{current:base},sessionRevision:crypto.randomUUID(),cadDraft:undefined});
    const next=send(text,true);
    await tick();
    reply("delta",{text:"MUTIS_DRAW: Hộp bao đèn"});
    await tick();
    const prompt=calls.at(-1).messages.at(-1).content;
    const separate=text.includes("bản vẽ mới");
    assert.equal(view().editingCadPath,separate?undefined:lampPath);
    for(const part of base.parts)assert.equal(prompt.includes(part.id),!separate,text);
    if(!separate)assert.match(prompt,/Reuse existing components by ID/);
    reply("delta",{text:prompt.match(/CAD_[\da-f-]{36}/)[0]+'\n{"op":"program","parts":[{"name":"Hộp"}]}'});
    await next;
    assert.equal(view().editingCadPath,undefined);
    assert.equal(preview.activeCad(id).path===lampPath,!separate);
    assert.equal(preview.previewStoreFor(id).getState().files.length,separate?2:1);
    if(!separate)assert.equal(preview.activeCad(id).cadDraft.base,base);
  }
  preview.clearChatPreview(id);
  const background = send("Background request", true);
  await Promise.resolve();
  store().reset();
  reply("error", { text: "Background stream failed" });
  await background;
  assert.deepEqual(store().unseenChatOutcomes, [{ id, outcome: "failed" }]);
  forgetActiveChat(id);
});
