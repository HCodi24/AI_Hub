import { useMemo } from "react";
import { ChevronRight, Eye, EyeOff, Folder } from "lucide-react";
import { CadFileIcon } from "@/components/icons/cad-file-icon";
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

type RowProps = Omit<Props, "parts" | "matches"> & { part: Part; file?: string; label: string };

export function SinglePartRow({ part, file, label, chosen, visible, toggle, select }: RowProps) {
  const show = !visible(part);
  const action = (show ? "Hiện " : "Ẩn ") + label;
  return <div className={file ? styles.fileGroup : styles.subgroup}>
    <button type="button" className={styles.singleFile} data-index={part.index}
      title={[file, part.branch, part.name].filter(Boolean).join(" › ")}
      aria-pressed={chosen === part} onClick={() => select(part)}>
      <CadFileIcon kind="step" size={file ? 20 : 16} aria-hidden="true" />
      <span>{label}</span>
      {part.color && <i className={styles.partColor} style={{ background: part.color }} aria-hidden="true" />}
    </button>
    <button type="button" className={styles.groupToggle} title={action} aria-label={action}
      onClick={() => toggle([part], show)}>
      {show ? <EyeOff size={15} /> : <Eye size={15} />}
    </button>
  </div>;
}

export function AssemblyTree({ parts, matches, ...row }: Props) {
  const { visible, toggle } = row;
  const root = useMemo(() => partTree(parts), [parts]);
  const matching = useMemo(() => new Set(matches), [matches]);
  const singleRoot = root.children.size === 1 && root.leaves.length === 0;

  function render(node: PartBranch) {
    return <>
      {Array.from(node.children.values(), child => {
        if (!child.all.some(part => matching.has(part))) return null;
        if (child.all.length === 1) {
          const part = child.all[0];
          return <SinglePartRow key={child.id} part={part} label={child.name || part.label} {...row} />;
        }
        const show = !child.all.every(visible);
        const action = (show ? "Hiện cả nhánh " : "Ẩn cả nhánh ") + child.name;
        return <div className={styles.subgroup} key={child.id}>
          <details open={matches !== parts || (node === root && singleRoot)}>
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
        <SinglePartRow key={part.id} part={part} label={part.label} {...row} />
      ))}
    </>;
  }
  return render(root);
}
