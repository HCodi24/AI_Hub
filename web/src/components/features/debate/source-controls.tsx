import { Input } from "@/components/input/input";
import { useId } from "react";
import { z } from "zod";
import { Dropdown } from "@/components/select/select";
import { useProviderConnections } from "@/lib/provider-connections";
import { isModelVisible, useModelVisibility } from "@/lib/model-visibility";
import { deepseekLabel, providerDisplayLabel, shortModelName } from "@/lib/model-display-label";
import { PermissionSchema, EffortSchema } from "@/schema/chat.schema";
import type { ProviderSummary } from "@/schema/config.schema";
import type { Mutis } from "@/schema/mutis.schema";
import { effortsFor, effortFor, PERMISSIONS } from "@/constants/chat";
import { chatText } from "@/text/chat";
import { cardText as t } from "@/text/cards";
type Value = { assignee: string; model?: string | null; effort: z.infer<typeof EffortSchema>; permission?: z.infer<typeof PermissionSchema> | null };
type MutisRoles = Pick<Mutis, "lead" | "worker" | "checker">;
/** DeepSeek V4.1 Flash models get an app-controlled selector with short labels instead of the native datalist. */
const isDeepSeekFlash = (model: string) => deepseekLabel(model)?.startsWith("V4.1 F") ?? false;
export function SourceControls({ providers, mutisRoles, value, change, disabled, showPermission = true }: { providers: ProviderSummary[]; mutisRoles?: MutisRoles; value: Value; change: (value: Value) => void; disabled?: boolean; showPermission?: boolean }) {
  const modelsId = useId();
  const statuses = useProviderConnections(providers);
  const hiddenModels = useModelVisibility(state => state.hiddenModels);
  const provider = providers.find(p => p.id === value.assignee);
  const models = provider?.models.filter(model => isModelVisible(hiddenModels, provider.id, model));
  const currentModel = value.model || "";
  const flashModels = (models?.some(isDeepSeekFlash) ?? false) || isDeepSeekFlash(currentModel);
  const hasShortLabel = Boolean(deepseekLabel(currentModel));
  return <div><label>{t.source}<Dropdown value={value.assignee} disabled={disabled} onChange={event => {
    const id = event.target.value; const role = id.startsWith("role:") ? mutisRoles?.[id.slice(5) as keyof MutisRoles] : undefined;
    const next = providers.find(p => p.id === (role?.provider_id || id));
    change({ ...value, assignee: next?.id || id, model: role?.model || next?.models.find(model => isModelVisible(hiddenModels, next.id, model)) || "", effort: role?.effort || "default", permission: "write" });
  }}><option value="">{t.source}</option>{providers.map(p => <option key={p.id} value={p.id} disabled={statuses[p.id]?.ok === false}>{providerDisplayLabel(p.name)}{statuses[p.id]?.ok === false ? ` · ${t.missingSource}` : ""}</option>)}
    {mutisRoles && Object.entries(mutisRoles).map(([key, role]) => <option key={key} value={`role:${key}`} disabled={statuses[role.provider_id]?.ok === false}>MutiS · {key}</option>)}</Dropdown></label>
    {flashModels ? <>
      <label>{t.model}<Dropdown value={currentModel} disabled={disabled} onChange={event => change({ ...value, model: event.target.value })}>
        {!currentModel && <option value="">{t.modelPlaceholder}</option>}
        {currentModel && !models?.includes(currentModel) && <option value={currentModel}>{shortModelName(currentModel)}</option>}
        {models?.map(model => <option key={model} value={model}>{shortModelName(model)}</option>)}
      </Dropdown></label>
      <label>{t.customModel}<Input key={`${value.assignee}:${value.model}`} defaultValue={hasShortLabel ? "" : currentModel} disabled={disabled} placeholder={t.customModelPlaceholder} onBlur={event => {
        const next = event.target.value;
        if (next === currentModel || (!next && hasShortLabel)) return;
        change({ ...value, model: next });
      }} /></label>
    </> : <label>{t.model}<Input list={modelsId} key={`${value.assignee}:${value.model}`} defaultValue={currentModel} disabled={disabled} onBlur={event => { if (event.target.value !== value.model) change({ ...value, model: event.target.value }); }} /><datalist id={modelsId}>{models?.map(model => <option key={model} value={model} label={shortModelName(model)}>{shortModelName(model)}</option>)}</datalist></label>}
    <label>{t.effort}<Dropdown value={effortFor(value.model || "", value.effort, provider?.kind)} disabled={disabled} onChange={event => change({ ...value, effort: EffortSchema.parse(event.target.value) })}>{effortsFor(value.model || "", provider?.kind).map(e => <option key={e} value={e}>{chatText[e]}</option>)}</Dropdown></label>
    {showPermission && <label>{t.permission}<Dropdown value={value.permission || "write"} disabled={disabled} onChange={event => change({ ...value, permission: PermissionSchema.parse(event.target.value) })}>{PERMISSIONS.map(e => <option key={e} value={e} disabled={e === "full" && !provider?.kind.endsWith("_cli")}>{chatText[e]}</option>)}</Dropdown></label>}
    {showPermission && provider && !provider.kind.endsWith("_cli") && <small>{t.noCommands}</small>}
  </div>;
}
