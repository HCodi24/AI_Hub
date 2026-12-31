import { Input } from "@/components/input/input";
import { create } from "zustand";
import styles from "./project-pane.module.css";

const preference="mscad-live-build";
export const useLiveBuild=create<boolean>(()=>{
  try{return localStorage.getItem(preference)==="1";}catch{return false;}
});

export function LiveBuildToggle(){
  const enabled=useLiveBuild();
  return <label className={styles.liveToggle} title="Hiện từng chi tiết ngay khi AI dựng xong">
    <Input type="checkbox" checked={enabled} onChange={event=>{
      const next=event.target.checked;
      useLiveBuild.setState(next);
      try{localStorage.setItem(preference,next?"1":"0");}catch{/* Session only. */}
    }}/>
    Xem từng chi tiết
  </label>;
}
