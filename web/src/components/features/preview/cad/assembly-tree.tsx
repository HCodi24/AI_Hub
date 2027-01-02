import { Input } from "@/components/input/input";
import { Button } from "@/components/button/button";
import { useMemo, useState, type ReactNode } from "react";
import { ChevronRight, Eye, EyeOff, Folder, Move } from "lucide-react";
import type { Project } from "@/lib/cad/mscad";
import { CadFileIcon } from "@/components/icons/cad-file-icon";
import { partTree, type Part, type PartBranch } from "@/lib/cad/assembly-parts";
import styles from "./model-tree.module.css";

type Group = NonNullable<Project["groups"]>[number];
export type GroupControls = {
  groups: Group[];
  apply: (edit:{id:string;xyz:(string|number)[];angle?:string|number})=>Promise<void>;
};

function GroupPosition({group,apply,close}:{group:Group;apply:GroupControls["apply"];close:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  return <form className={styles.groupPosition} onSubmit={async event=>{
    event.preventDefault();
    const data=new FormData(event.currentTarget);
    const read=(key:string)=>{
      const raw=String(data.get(key)).trim();
      if(raw.startsWith("="))return raw;
      const value=Number(raw.replace(",","."));
      if(!raw || !Number.isFinite(value))throw Error("Nhập số hoặc biểu thức bắt đầu bằng =.");
      return value;
    };
    setBusy(true);
    try {
      await apply({id:group.id,xyz:["X","Y","Z"].map(read),angle:group.hinge?read("angle"):undefined});
      close();
    } catch(e) {setError(e instanceof Error?e.message:String(e));}
    finally {setBusy(false);}
  }}>
    <strong>Vị trí trong {group.parent??"bản vẽ"} (mm)</strong>
    {["X","Y","Z"].map((key,i)=><label key={key}>{key}
      <Input required name={key} defaultValue={group.xyz?.[i]??0} disabled={busy}/>
    </label>)}
    {group.hinge && <label>Góc {group.hinge.axis} ({group.hinge.min}° … {group.hinge.max}°)
      <Input required name="angle" defaultValue={group.hinge.angle} disabled={busy}/>
    </label>}
    {error && <span role="alert">{error}</span>}
    <div><Button variant="plain" type="button" disabled={busy} onClick={close}>Hủy</Button>
      <Button variant="plain" type="submit" disabled={busy}>{busy?"Đang dựng…":"Áp dụng"}</Button></div>
  </form>;
}

type Props = {
  outline?: (id:string)=>ReactNode;
  swatch?: (id:string)=>ReactNode;
  groupControls?:GroupControls;
  project?: boolean;
  parts: Part[];
  matches: Part[];
  chosen?: Part;
  visible: (part: Part) => boolean;
  toggle: (parts: Part[], show: boolean) => void;
  select: (part: Part) => void;
  openMenu: (event: React.MouseEvent, label: string, items: Part[]) => void;
};

type RowProps = Omit<Props, "parts" | "matches"> & { part: Part; file?: string; label: string };

export function SinglePartRow({ part, file, label, chosen, visible, toggle, select, outline, swatch, openMenu }: RowProps) {
  const menu = (event: React.MouseEvent) => openMenu(event, label, [part]);
  const [expanded,setExpanded]=useState(false);
  const show = !visible(part);
  const action = (show ? "Hiện " : "Ẩn ") + label;
  return <div className={file ? styles.fileGroup : styles.subgroup}>
    {part.partId && outline ? <details className={styles.partHistory} onToggle={e=>setExpanded(e.currentTarget.open)}>
      <summary data-index={part.index} data-hidden={show} aria-current={chosen===part}
        title={part.name} aria-haspopup="menu" onContextMenu={menu} onClick={()=>select(part)}>
        <CadFileIcon kind="step" size={16} aria-hidden="true"/>
        <span>{label}</span>
        {swatch?.(part.partId) ?? (part.color && <i className={styles.partColor} style={{background:part.color}} aria-hidden="true"/>)}
        <ChevronRight size={13} aria-hidden="true"/>
      </summary>
      {expanded && outline(part.partId)}
    </details> : <Button variant="plain" type="button" className={styles.singleFile} data-index={part.index} data-hidden={show}
      title={[file, part.branch, part.name].filter(Boolean).join(" › ")}
      aria-haspopup="menu" onContextMenu={menu} aria-pressed={chosen === part} onClick={() => select(part)}>
      <CadFileIcon kind="step" size={file ? 20 : 16} aria-hidden="true" />
      <span>{label}</span>
      {part.color && <i className={styles.partColor} style={{ background: part.color }} aria-hidden="true" />}
    </Button>}
    <Button variant="plain" type="button" className={styles.groupToggle} title={action} aria-label={action}
      onClick={() => toggle([part], show)}>
      {show ? <EyeOff size={15} /> : <Eye size={15} />}
    </Button>
  </div>;
}

export function AssemblyTree({ parts, matches, project, groupControls, ...row }: Props) {
  const [active,setActive]=useState<string>();
  const { visible, toggle } = row;
  const root = useMemo(() => partTree(parts), [parts]);
  const matching = useMemo(() => new Set(matches), [matches]);
  const singleRoot = root.children.size === 1 && root.leaves.length === 0;

  function render(node: PartBranch) {
    return <>
      {Array.from(node.children.values(), child => {
        if (!child.all.some(part => matching.has(part))) return null;
        if (!project && child.all.length === 1) {
          const part = child.all[0];
          return <SinglePartRow key={child.id} part={part} label={child.name || part.label} {...row} />;
        }
        const count = child.all.filter(visible).length;
        const show = count !== child.all.length;
        const action = (show ? "Hiện cả nhánh " : "Ẩn cả nhánh ") + child.name;
        const group=groupControls?.groups.find(g=>child.id==="group:"+g.id);
        const selected=active===child.id;
        return <div className={project && node === root ? styles.projectBranch : styles.subgroup} key={child.id} data-movable={!!group}>
          <details open={matches !== parts || (node === root && singleRoot)}>
            <summary title={child.name} aria-haspopup="menu" onContextMenu={e => row.openMenu(e, child.name, child.all)}>
              <Folder size={14} aria-hidden="true" />
              <span>{child.name}</span>
              <small>{count === child.all.length ? count : count + "/" + child.all.length}</small>
              <ChevronRight size={13} aria-hidden="true" />
            </summary>
            {group && groupControls && selected && <GroupPosition group={group} apply={groupControls.apply} close={()=>setActive(undefined)}/>}
            {render(child)}
          </details>
          {group && <Button variant="plain" type="button" className={styles.moveGroup} title={"Di chuyển cụm "+group.id}
            aria-label={"Di chuyển cụm "+group.id} aria-pressed={selected} onClick={event=>{
              const details=event.currentTarget.previousElementSibling;
              if(details instanceof HTMLDetailsElement)details.open=true;
              setActive(selected?undefined:child.id);
            }}><Move size={14}/></Button>}
          <Button variant="plain" type="button" className={styles.groupToggle} title={action} aria-label={action}
            onClick={() => toggle(child.all, show)}>
            {show ? <EyeOff size={14} /> : <Eye size={14} />}
          </Button>
        </div>;
      })}
      {node.leaves.filter(part => matching.has(part)).map(part => (
        <SinglePartRow key={part.id} part={part} label={part.label} {...row} />
      ))}
    </>;
  }
  return render(root);
}
