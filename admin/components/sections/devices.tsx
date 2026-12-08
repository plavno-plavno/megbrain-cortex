"use client";

import { useState } from "react";
import { Laptop } from "lucide-react";
import { api, ApiError, fmt } from "@/lib/api";
import { Confirm } from "@/components/confirm";
import { Button } from "@/components/ui/button";
import { Badge, List, Notice, Row } from "@/components/ui/fields";
import type { Can } from "@/components/console";
import { useT } from "@/lib/i18n";

export interface DeviceView {
  deviceId: string;
  userId: string;
  owner?: string;
  name: string;
  platform: string;
  status: "active" | "revoked";
  registeredAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
}

/** Состояние устройства для показа: восстановленное ждёт нового входа пользователя. Подпись — ключ перевода. */
export function deviceState(d: DeviceView): { label: string; tone: "ok" | "bad" | "warn" } {
  if (d.status === "revoked") return { label: "отозвано", tone: "bad" };
  if (d.revokedAt && (!d.lastSeenAt || d.lastSeenAt <= d.revokedAt)) return { label: "ожидает входа", tone: "warn" };
  return { label: "активно", tone: "ok" };
}

export function DeviceRows({ devices, can, onChanged, compact }: { devices: DeviceView[]; can: Can; onChanged: () => Promise<void> | void; compact?: boolean }) {
  const t = useT();
  const [revoking, setRevoking] = useState<DeviceView | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const restore = async (d: DeviceView) => {
    setMsg(null);
    try {
      await api(`/devices/${encodeURIComponent(d.deviceId)}/restore`, { method: "POST", body: {} });
      await onChanged();
      setMsg({ tone: "ok", text: t("Устройство «{name}» восстановлено и ждёт нового входа пользователя.", { name: d.name }) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось восстановить") });
    }
  };
  return (
    <div className="space-y-3">
      {msg ? (
        <Notice tone={msg.tone} testId="device-msg">
          {msg.text}
        </Notice>
      ) : null}
      <List testId="devices-list" empty={t("Устройств нет.")}>
        {devices.map((d) => {
          const st = deviceState(d);
          return (
            <Row key={d.deviceId} testId="device-row" className={compact ? "px-0" : undefined}>
              {!compact ? (
                <span className="row-thumb grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent">
                  <Laptop className="h-4 w-4 text-muted-foreground" />
                </span>
              ) : null}
              <div className="row-title min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {d.name} <span className="text-xs font-normal text-muted-foreground">{d.platform}</span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {d.owner ? `${d.owner} · ` : ""}
                  {t("последний вход {date}", { date: fmt(d.lastSeenAt) })}
                  {d.status === "revoked" ? (
                    <span data-testid="device-revoked-info">
                      {" "}
                      {t("· отозвано {date}", { date: fmt(d.revokedAt) })}
                      {d.revokedBy ? ` (${d.revokedBy})` : ""}
                    </span>
                  ) : null}
                </p>
              </div>
              <Badge tone={st.tone} testId="device-status">
                {t(st.label)}
              </Badge>
              {d.status === "active" && can("admin:devices:revoke") ? (
                <Button variant="destructive" className="px-3 py-1 text-xs" onClick={() => setRevoking(d)} data-testid="device-revoke">
                  {t("Отозвать")}
                </Button>
              ) : null}
              {d.status === "revoked" && can("admin:devices:restore") ? (
                <Button variant="outline" className="px-3 py-1 text-xs" onClick={() => void restore(d)} data-testid="device-restore">
                  {t("Восстановить")}
                </Button>
              ) : null}
            </Row>
          );
        })}
      </List>
      {revoking ? (
        <Confirm
          title={t("Отозвать устройство?")}
          object={`${revoking.name} (${revoking.platform})${revoking.owner ? ` — ${revoking.owner}` : ""}`}
          consequences={t("Сессия устройства прекратится сразу, открытые соединения будут закрыты, обновление токена будет отклонено.")}
          action={t("Отозвать")}
          onClose={() => setRevoking(null)}
          onConfirm={async (reason) => {
            await api(`/devices/${encodeURIComponent(revoking.deviceId)}/revoke`, { method: "POST", body: { reason: reason || undefined } });
            await onChanged();
            setMsg({ tone: "ok", text: t("Устройство «{name}» отозвано.", { name: revoking.name }) });
          }}
        />
      ) : null}
    </div>
  );
}
