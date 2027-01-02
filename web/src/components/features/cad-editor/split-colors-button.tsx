import { Palette, Puzzle } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/button/button";
import type { Part } from "@/lib/cad/mscad";
import { previewText } from "@/text/preview";
import { useCardStore } from "../chat/card-store";
import { useChatStore } from "../chat/chat-store";
import { notify } from "@/components/toast/toast";
import { cadAction } from "../preview/cad/cad-session";

export function SplitColorsButton({ storeId, path, parts, building, picks }: {
  picks: { part: string; point: number[] }[];
  storeId: string | null; path: string; parts: Part[]; building: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const streaming = useChatStore(s => s.streaming);
  const running = useCardStore(s => s.running);
  const sending = useRef(false);

  const blocked = busy ? "Đang tách…" : streaming || running ? previewText.aiReplying
    : building ? previewText.cadBuilding
    : undefined;

  function button(joint: boolean) {
    const reason = blocked ?? (joint ? picks.length ? undefined : "Bấm vào bộ phận cần tách trước (giữ Ctrl để chọn nhiều)"
      : new Set(parts.map(p => p.color.toLowerCase())).size < 2 ? previewText.needTwoColors : undefined);

    return <Button size="sm" disabled={!!reason} title={reason} onClick={async event => {
      if (event.detail > 1 || sending.current || reason) return;
      sending.current = true;
      setBusy(true);
      try {
        const result = await cadAction(storeId, path, joint ? { op: "splitjoint", picks } : { op: "splitcolors" });
        if (!result?.split) return notify("Phiên CAD đã thay đổi.");
        const { count, skipped } = result.split;
        const why = [...new Set(skipped)].join("; ");
        if (joint && !count) return notify(why);
        notify(`Đã tách ${joint ? "khớp" : "màu"} ${count} chi tiết.` + (why ? " Bỏ qua " + why : ""));
      } catch (error) {
        notify(String(error));
      } finally {
        sending.current = false;
        setBusy(false);
      }
    }}>
      {joint ? <><Puzzle size={16} aria-hidden="true" />Tách khớp{picks.length > 1 && ` (${picks.length})`}</>
        : <><Palette size={16} aria-hidden="true" />{previewText.splitColors}</>}
    </Button>;
  }
  return <>{button(false)}{button(true)}</>;
}
