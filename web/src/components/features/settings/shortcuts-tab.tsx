import { Input } from "@/components/input/input";
import { Button } from "@/components/button/button";
import { Card } from "@/components/surface/surface";
import { Fragment, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { settingsText as t } from "@/text/settings";
import styles from "./shortcuts-tab.module.css";

function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .trim();
}

export function ShortcutsTab() {
  const [query, setQuery] = useState("");
  const copy = t.shortcuts;

  const filteredGroups = useMemo(() => {
    const needle = normalizeSearch(query);
    if (!needle) return copy.groups;
    return copy.groups
      .map(group => {
        const groupMatch = normalizeSearch(group.title).includes(needle);
        if (groupMatch) return group;
        const items = group.items.filter(item => {
          const keysText = item.combos.map(combo => combo.join(" ")).join(" ");
          const haystack = normalizeSearch(`${item.action} ${item.description ?? ""} ${keysText}`);
          return haystack.includes(needle);
        });
        return items.length > 0 ? { ...group, items } : null;
      })
      .filter((group): group is NonNullable<typeof group> => group !== null);
  }, [copy.groups, query]);

  return (
    <div className={styles.wrap}>
      <p className={styles.lead}>{copy.lead}</p>
      <div className={styles.searchWrap}>
        <Search size={15} className={styles.searchIcon} aria-hidden="true" />
        <Input
          type="search"
          className={styles.searchInput}
          value={query}
          onChange={event => setQuery(event.target.value)}
          placeholder={copy.searchPlaceholder}
          aria-label={copy.searchLabel}
        />
        {query && (
          <Button variant="plain"
            type="button"
            className={styles.clearBtn}
            aria-label={copy.clearSearch}
            onClick={() => setQuery("")}
          >
            <X size={14} aria-hidden="true" />
          </Button>
        )}
      </div>

      {filteredGroups.length === 0 ? (
        <p className={styles.empty}>{copy.noMatch(query.trim())}</p>
      ) : (
        filteredGroups.map(group => (
          <section key={group.id} className={styles.section} aria-labelledby={`shortcuts-group-${group.id}`}>
            <h4 id={`shortcuts-group-${group.id}`} className={styles.sectionTitle}>{group.title}</h4>
            <Card as="ul" className={styles.card}>
              {group.items.map(item => (
                <li key={item.id} className={styles.row}>
                  <div className={styles.meta}>
                    <span className={styles.actionTitle}>{item.action}</span>
                    {item.description && <p className={styles.actionDesc}>{item.description}</p>}
                  </div>
                  <div className={styles.keys}>
                    {item.combos.map((combo, comboIdx) => (
                      <Fragment key={combo.join("+")}>
                        {comboIdx > 0 && <span className={styles.or} aria-hidden="true">{copy.or}</span>}
                        <span className={styles.combo}>
                          {combo.map((keyLabel, keyIdx) => (
                            <Fragment key={`${keyLabel}-${keyIdx}`}>
                              {keyIdx > 0 && <span className={styles.plus} aria-hidden="true">+</span>}
                              <kbd className={styles.kbd}>{keyLabel}</kbd>
                            </Fragment>
                          ))}
                        </span>
                      </Fragment>
                    ))}
                  </div>
                </li>
              ))}
            </Card>
          </section>
        ))
      )}
    </div>
  );
}
