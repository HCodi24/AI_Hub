import type { ComponentType, ReactNode } from "react";
import { AlertTriangle, BookOpen, Box, ChevronRight, FileEdit, FileText, Info, ShieldCheck, ShieldX, Shrink, Wrench, type LucideProps } from "lucide-react";
import type { CadTurn } from "../../preview/preview-file-store";
import { ActivityIcon } from "@/components/icons/activity-icon";
import { CommandIcon } from "@/components/icons/command-icon";
import { PlugIcon } from "@/components/icons/plug-icon";
import { TokenIcon } from "@/components/icons/token-icon";
import { providerDisplayLabel } from "@/lib/model-display-label";
import { chatText } from "@/text/chat";
import styles from "../chat-message.module.css";
import type { ChatMessage } from "@/schema/chat.schema";
import { splitTaskBlock } from "@/lib/task-block";

export function activityImages(logs: string[], files: ChatMessage["files"], folder: string) {
  const images = new Set<string>();
  const root = folder.replaceAll("\\", "/").replace(/\/+$/, "");
  function add(raw: string, deleted = false) {
    const path = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!/\.(png|jpe?g|webp|gif)$/i.test(path) || /^(?:\/\/|[a-z]+:\/\/)|[\r\n]/i.test(path)) return;
    const key = root && path.startsWith(root + "/") ? path.slice(root.length + 1) : path;
    images.delete(key);
    if (!deleted) images.add(key);
  }
  for (const log of logs) {
    const match = /^(?:Đã tạo ảnh: |Đọc ảnh: |Read file |Đọc )(.+)$/i.exec(log);
    if (match) add(match[1]);
  }
  for (const file of files) add(file.path, file.status === "deleted");
  return [...images];
}

/** One activity entry per supplied log, in the original order; `Command:`/`Lệnh:`/`Bash:` lines are real shell commands. */
const COMMAND = /^(?:Command|Lệnh|Bash):\s*([\s\S]*)$/i;

const FAILURE = /^(?:MCP .* không dùng được|CodeGraph không dùng được|error:)/i;

const MCP = /^MCP (\S+) › (.+)$/;

const TOKEN = /^Token:/;

function hasVisibleContent(text: string) {
  return splitTaskBlock(text, false).text
    .replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)|```mutis-delegate[\s\S]*?(?:\n```|$)/gi, "")
    .trim().length > 0;
}

/** Split the raw reply before task cards and other hidden markup change its length. */
export function activityTimeline({content, logs, log_offsets, files}: Pick<ChatMessage, "content" | "logs" | "log_offsets" | "files">, folder: string) {
  const groups: {offset: number; text: string; logs: string[]; paths: string[]}[] = [];
  let start = 0;
  const deleted = files.filter(file => file.status === "deleted");
  const seen = new Set<string>();
  const blocks = [...content.matchAll(/^ *(?:```|~~~)[^\n]*\n[\s\S]*?(?:^ *(?:```|~~~) *$|(?![\s\S]))|<memory\b[^>]*>[\s\S]*?(?:<\/memory>|(?![\s\S]))/gmi)];
  for (let i = 0; i < logs.length; i++) {
    let offset = Math.max(start, Math.min(content.length, log_offsets?.[i] ?? content.length));
    for (const block of blocks) {
      if (block.index >= offset) break;
      offset = Math.max(offset, block.index + block[0].length);
    }
    const text = content.slice(start, offset);
    const previous = groups.at(-1);
    if (previous && !hasVisibleContent(text)) {
      previous.logs.push(logs[i]);
    } else groups.push({offset, text, logs: [logs[i]], paths: []});
    start = offset;
  }
  for (const group of groups) {
    group.paths = activityImages(group.logs, deleted, folder);
    for (const path of group.paths) seen.add(path);
  }
  const remaining = activityImages([], files, folder).filter(path => !seen.has(path));
  const tail = content.slice(start);
  if (remaining.length && groups.length && !hasVisibleContent(tail)) groups[groups.length - 1].paths.push(...remaining);
  else if (tail || remaining.length) groups.push({offset: content.length, text: tail, logs: [], paths: remaining});
  return groups;
}

/** A log that reads a SKILL.md of MutiS's built-in, CAD, or shared store (not a skill file of the project). */
const SKILL = /(?:builtin-skills|cad-skills|(?:ai-hub|data)[\\/]+skills)[\\/]+([\w-]+)[\\/]+SKILL\.md/i;

/** Server-injected MSCAD skills log emitted at the start of a CAD turn. */
const CAD_SKILLS = /^Skill CAD:\s*([^\r\n]+)$/i;

/** Rust `worker_log` prefixes a line with `<worker name>: `; only strip it when the rest is a known log. */
const WORKER_PREFIX = /^([^:\r\n]+):\s+([\s\S]+)$/;

/** Coordinator assignment line: `Giao <worker name>: <task> (lần a/b)`. */
const ASSIGN = /^Giao ([^:\r\n]+):\s*([\s\S]*)$/;

/** Labels that are already action/status prefixes, never worker names. */
const NOT_WORKER = /^(?:Command|Lệnh|Bash|Công cụ|MCP|Token|Skill CAD|Cảnh báo|error|Read file|Đọc|Sửa|Đã sửa|Bạn đã cho phép|Giữ phiên|Bước|nén ngữ cảnh|từ chối|Đã chặn|Giao)(?:\s|$)/i;

function extractSkillNames(text: string): string[] {
  const fromFile = SKILL.exec(text)?.[1];
  if (fromFile) return [fromFile];
  const fromCad = CAD_SKILLS.exec(text)?.[1];
  if (fromCad) return fromCad.split(/\s*,\s*/).map(name => name.trim()).filter(Boolean);
  return [];
}

type LogDescription = { Icon: ComponentType<LucideProps>; label: ReactNode; danger: boolean; command?: string; ran: boolean; recognized: boolean };

/** Classifies one log line without a worker prefix; `recognized` is false when only the default Info rule applies. */
function classify(text: string): LogDescription {
  const danger = FAILURE.test(text) || /^error/i.test(text);
  const command = COMMAND.exec(text)?.[1];
  const mcp = MCP.exec(text);
  const assign = ASSIGN.exec(text);
  let Icon: ComponentType<LucideProps> = Info;
  let label: ReactNode = text.split(/\r?\n/)[0];
  let recognized = false;
  let ran = false;

  const skill = SKILL.exec(text)?.[1];
  const cadSkills = CAD_SKILLS.exec(text)?.[1]?.split(/\s*,\s*/).map(name => name.trim()).filter(Boolean);

  if (danger || /^Cảnh báo:/.test(text)) { Icon = AlertTriangle; recognized = true; }
  else if (assign) {
    Icon = Info;
    label = `Giao ${providerDisplayLabel(assign[1].trim())}: ${assign[2].split(/\r?\n/)[0]}`;
    recognized = true;
  }
  else if (skill) {
    Icon = BookOpen;
    label = <>{chatText.usingSkill} <strong>{skill}</strong></>;
    recognized = true;
  }
  else if (cadSkills?.length) {
    Icon = BookOpen;
    label = <>{chatText.usingSkill} <strong>{cadSkills.join(", ")}</strong></>;
    recognized = true;
  }
  else if (command !== undefined) {
    Icon = CommandIcon;
    label = <>{chatText.ranCommand} <code>{command || chatText.command}</code></>;
    recognized = true;
    ran = true;
  } else if (mcp) {
    Icon = PlugIcon;
    label = <><strong>{mcp[1]}</strong> › {mcp[2]}</>;
    recognized = true;
  } else if (/^(?:Read file|Đọc) /.test(text)) { Icon = FileText; recognized = true; }
  else if (/^(?:Đã sửa|Sửa) /.test(text)) { Icon = FileEdit; recognized = true; }
  else if (/^Bạn đã cho phép/.test(text)) { Icon = ShieldCheck; recognized = true; }
  else if (/(?:từ chối|Đã chặn)/i.test(text)) { Icon = ShieldX; recognized = true; }
  else if (/^Token:/.test(text)) { Icon = TokenIcon; recognized = true; }
  else if (/nén ngữ cảnh/.test(text)) { Icon = Shrink; recognized = true; }
  else if (/^Công cụ:[ \t]*(?:(?:read|view)_\w+|list_dir(?:ectory)?|(?:grep|search|find)(?:_\w+)?)[ \t]*(?=\r?\n|$)/i.test(text)) { Icon = FileText; recognized = true; }
  else if (/^Công cụ:[ \t]*(?:write_file|edit_file|replace_\w+|write_to_file|apply_patch|multi_edit|create_file)[ \t]*(?=\r?\n|$)/i.test(text)) { Icon = FileEdit; recognized = true; }
  else if (/^Công cụ:[ \t]*(?:run_command|run_shell(?:_\w+)?|bash|shell)[ \t]*(?=\r?\n|$)/i.test(text)) { Icon = CommandIcon; recognized = true; }
  else if (/^Công cụ:/.test(text)) { Icon = Wrench; recognized = true; }
  else if (/^(?:Giữ phiên|Bước)\b/.test(text)) { Icon = Info; recognized = true; }
  else if (/^diff lấy từ so sánh file/.test(text)) { Icon = Info; recognized = true; }

  return { Icon, label, danger, command, ran, recognized };
}

/** Splits `<worker name>: <content>` only when the prefix is a plausible worker name. */
function workerPrefix(text: string): { worker: string; content: string } | undefined {
  const match = WORKER_PREFIX.exec(text);
  if (!match) return;
  const worker = match[1].trim();
  const content = match[2];
  if (!worker || /[\\/]/.test(worker) || /^[A-Za-z]$/.test(worker)) return;
  if (NOT_WORKER.test(worker)) return;
  return { worker, content };
}

function withWorker(worker: string, label: ReactNode): ReactNode {
  return typeof label === "string" ? `${worker}: ${label}` : <>{worker}: {label}</>;
}

/** Picks the icon and one-line label for a log; first matching rule wins. */
export function describeLog(text: string): { Icon: ComponentType<LucideProps>; label: ReactNode; danger: boolean; command?: string; ran: boolean } {
  const prefix = workerPrefix(text);
  if (prefix) {
    const inner = classify(prefix.content);
    if (inner.recognized) {
      const worker = providerDisplayLabel(prefix.worker);
      return { ...inner, label: withWorker(worker, inner.label) };
    }
  }
  return classify(text);
}

type ActivityEntryData = ReturnType<typeof describeLog> & { text: string; sourceIndex: number };
type ActivityItem = { kind: "entry"; entry: ActivityEntryData } | { kind: "group"; key: string; entries: ActivityEntryData[] };

/** One expandable activity row; reused for single entries and for the rows inside a command group. */
function ActivityEntry({ text, Icon, label, danger, command }: ActivityEntryData) {
  return <details className={styles.activityEntry}>
    <summary className={styles.activitySummary}>
      <Icon size={16} aria-hidden="true" data-danger={danger} />
      <span className={styles.activityLabel} title={command ?? text}>{label}</span>
      <ChevronRight size={16} aria-hidden="true" />
    </summary>
    <pre className={styles.logs}>{text}</pre>
  </details>;
}

export type CadActivity = { label:string; detail?:string; running?:boolean; failed?:boolean };

export function describeCadActivity(turn:CadTurn|undefined, building:boolean, deleted:boolean):CadActivity|undefined {
  if(deleted)return {label:"Đã xóa bản vẽ"};
  if(building)return {label:turn?.looked?"Đang kiểm tra bản vẽ":"Đang dựng mô hình",running:true};
  if(!turn)return;
  if(turn.stopped)return {label:"Đã dừng",detail:turn.text};
  if(turn.failed){
    const assembly=turn.text?.match(/^Bản nháp · Đã dựng (\d+\/\d+) chi tiết\. Chưa đạt lắp ráp · /);
    if(assembly)return {label:"Đã dựng "+assembly[1]+" · Chưa đạt lắp ráp",detail:turn.text,failed:true};
    // Older saved turns only carry the draft summary and measurement as text.
    const match=turn.text?.match(/^Bản nháp · Đã dựng (\d+)\/(\d+) chi tiết\. .* · Đo được .* mm, cần /);
    const label=match && match[1]===match[2] ? `Đã dựng ${match[1]}/${match[2]} · Sai kích thước` : "Chưa dựng được";
    return {label,detail:turn.text,failed:true};
  }
  if(turn.saved)return {label:"Đã vẽ và lưu",detail:turn.text};
  return {label:turn.text?"Đã dựng mô hình":"Đã nhận lệnh vẽ",detail:turn.text};
}

export function ChatActivity({ logs, running, groupCommands = false, cad, inline }: { logs: string[]; provider?: string; running?: boolean; groupCommands?: boolean; cad?:CadActivity; inline?: boolean }) {
  // Codex reports usage after every model call: show those lines as one entry (the last report, with the call count) that opens to all of them.
  const tokenLogs = logs.filter(text => TOKEN.test(text));
  const lastToken = logs.findLastIndex(text => TOKEN.test(text));
  const entries: ActivityEntryData[] = logs.flatMap((text, index) => {
    const entry = { text, ...describeLog(text), sourceIndex: index };
    if (tokenLogs.length < 2 || !TOKEN.test(text)) return [entry];
    if (index !== lastToken) return [];
    return [{ ...entry, text: tokenLogs.join("\n"), label: `${text.split(/\r?\n/)[0]} · ${chatText.tokenCalls(tokenLogs.length)}` }];
  });
  // A failed MCP start or tool call opens the list by itself so the failure is not hidden.
  const failed = logs.some(text => FAILURE.test(text));
  // CAD runs after the assistant stream ends. Render one live row without changing provider logs.
  if(cad)entries.unshift({
    Icon:Box, label:<><strong>MSCAD</strong> · {cad.label}</>, text:cad.detail || "MSCAD · "+cad.label,
    danger:!!cad.failed, ran:false, sourceIndex:-1,
  });
  const latest = cad ? entries[0] : running ? entries[entries.length - 1] : undefined;
  const skills = [...new Set(logs.flatMap(extractSkillNames))];
  const skillSummary = skills.length > 3 ? `${skills.slice(0, 2).join(", ")} +${skills.length - 2}` : skills.join(", ");
  const items: ActivityItem[] = [];
  if (groupCommands) {
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      if (!entry.ran) {
        items.push({ kind: "entry", entry });
        continue;
      }
      let end = index + 1;
      while (end < entries.length && entries[end].ran) end += 1;
      const run = entries.slice(index, end);
      if (run.length >= 2) items.push({ kind: "group", key: `group-${run[0].sourceIndex}`, entries: run });
      else items.push({ kind: "entry", entry: run[0] });
      index = end - 1;
    }
  } else {
    for (const entry of entries) items.push({ kind: "entry", entry });
  }
  const commands = entries.filter(entry => entry.ran).length;
  const reads = logs.filter(log => /^(Read file |Đọc )/.test(log)).length;
  const created = logs.filter(log => log.startsWith("Đã tạo ảnh: ")).length;
  const other = logs.filter(log => !TOKEN.test(log)).length - commands - reads - created;
  const summary = inline && (commands || reads || created) ? [
    commands && chatText.ranCommands(commands), reads && `Đọc ${reads} tệp`, created && `Tạo ${created} ảnh`,
    other > 0 && `${other} hoạt động khác`, failed && "Có lỗi",
  ].filter(Boolean).join(", ") : "";
  return <details className={styles.activity} open={failed || undefined} data-running={running || cad?.running || undefined}>
    <summary className={styles.activitySummary}>
      <ActivityIcon size={20} aria-hidden="true" className={styles.activityLogo} />
      <span className={styles.activityLabel}>{summary || `${chatText.activity} (${entries.length})`}</span>
      {skills.length > 0 && <span className={styles.activityLabel} title={skills.join(", ")}>· {chatText.usingSkill} <strong>{skillSummary}</strong></span>}
      {latest && <span className={styles.activityCurrent} role={cad?"status":undefined}>
        <span aria-hidden="true">·</span>
        <latest.Icon size={16} aria-hidden="true" data-danger={latest.danger} />
        <span className={styles.activityLabel}>{latest.label}</span>
      </span>}
      <ChevronRight size={16} aria-hidden="true" />
    </summary>
    <div className={styles.activityList}>
      {entries.length === 0 && <p className={styles.activityLabel}>{chatText.noActivity}</p>}
      {items.map(item => item.kind === "group"
        ? <details key={item.key} className={styles.activityEntry}>
            <summary className={styles.activitySummary}>
              <CommandIcon size={16} aria-hidden="true" />
              <span className={styles.activityLabel}>{chatText.ranCommands(item.entries.length)}</span>
              <ChevronRight size={16} aria-hidden="true" />
            </summary>
            <div className={styles.activityCommandGroupItems}>
              {item.entries.map(entry => <ActivityEntry key={`entry-${entry.sourceIndex}`} {...entry} />)}
            </div>
          </details>
        : <ActivityEntry key={`entry-${item.entry.sourceIndex}`} {...item.entry} />)}
    </div>
  </details>;
}
