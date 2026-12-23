import { ArrowUp, Square } from "lucide-react";
import { Button } from "@/components/button/button";
import { chatText } from "@/text/chat";
import styles from "./box.module.css";

type Props = {
  streaming: boolean;
  disabled: boolean;
  onStop: () => void;
};

export function SendButton({ streaming, disabled, onStop }: Props) {
  // During a run the send button queues the message; it appears once there is something to send.
  const label = streaming ? chatText.sendQueued : chatText.send;
  return <div className={styles.sendActions}>
    {streaming && <Button className={styles.sendButton} variant="primary" onClick={onStop} aria-label={chatText.stop} title={chatText.stop}>
      <Square size={18} aria-hidden="true" />
    </Button>}
    {(!streaming || !disabled) && <Button className={styles.sendButton} variant="primary" type="submit" disabled={disabled} aria-label={label} title={label}>
      <ArrowUp size={20} aria-hidden="true" />
    </Button>}
  </div>;
}
