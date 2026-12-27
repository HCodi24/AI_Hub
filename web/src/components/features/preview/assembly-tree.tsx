import { useMemo } from "react";
import { ChevronRight, Eye, EyeOff, Folder } from "lucide-react";
import { partTree, type Part, type PartBranch } from "@/lib/cad/assembly-parts";
import styles from "./model-pane.module.css";

type Props = {
  parts: Part[];
  matches: Part[];
  chosen?: Part;
  visible: (part: Part) => boolean;
  toggle: (parts: Part[], show: boolean) => void;
  select: (part: Part) => void;
};

export function AssemblyTree({ parts, matches, chosen, visible, toggle, select }: Props) {
  const root = useMemo(() => partTree(parts), [parts]);
  const matching = useMemo(() => new Set(matches), [matches]);

  function render(node: PartBranch) {
    return <>
      {Array.from(node.children.values(), child => {
        if (!child.all.some(part => matching.has(part))) return null;
        const show = !child.all.every(visible);
        const action = (show ? "Hiện cả nhánh " : "Ẩn cả nhánh ") + child.name;
        return <div className={styles.subgroup} key={child.id}>
          <details open>
            <summary title={child.name}>
              <Folder size={14} aria-hidden="true" />
              <span>{child.name}</span>
              <small>{child.all.length}</small>
              <ChevronRight size={13} aria-hidden="true" />
            </summary>
            {render(child)}
          </details>
          <button type="button" className={styles.groupToggle} title={action} aria-label={action}
            onClick={() => toggle(child.all, show)}>
            {show ? <EyeOff size={14} /> : <Eye size={14} />}
          </button>
        </div>;
      })}
      {node.leaves.filter(part => matching.has(part)).map(part => (
        <div key={part.id} className={styles.partRow} data-index={part.index}
          data-selected={chosen === part || undefined}>
          <input type="checkbox" checked={visible(part)} aria-label={"Hiển thị " + part.label}
            onChange={event => toggle([part], event.target.checked)} />
          {part.color && <i className={styles.partColor} style={{ background: part.color }} aria-hidden="true" />}
          <button type="button" title={[part.branch, part.name].filter(Boolean).join(" › ")}
            aria-pressed={chosen === part} onClick={() => select(part)}>{part.label}</button>
        </div>
      ))}
    </>;
  }
  return render(root);
}
