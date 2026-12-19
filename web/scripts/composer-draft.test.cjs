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

const drafts = loadSource("lib/composer-draft.ts");
const recentFolders = loadSource("lib/recent-folders.ts");
const { readComposerDraft, writeComposerDraft, replaceComposerDraft } = drafts;
const schema = loadSource("schema/chat.schema.ts", { "@/constants/chat": loadSource("constants/chat.ts") });
const { canChangeDraftFolder, useChatStore, trackRunningChat, releaseRunningChat, restoreRunningChat } = loadSource("components/features/chat/chat-store.ts", {
  "@/schema/chat.schema": schema,
  "@/lib/composer-draft": drafts,
  "@/lib/recent-folders": recentFolders,
  "../preview/preview-file-store": { clearChatPreview() {}, openReplyPreview() {}, saveDraftPreview() {} },
});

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
  releaseRunningChat(first.id);
  store().reset();
  assert.equal(store().draftText, "");
  store().load(second);
  assert.equal(store().draftText, "Bản nháp khác");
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
