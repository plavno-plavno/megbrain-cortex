import type { FormEvent, ReactNode } from "react";
import { MaskedHeading } from "@/components/ui/rolling-text";
import { useSmoothScroll } from "@/lib/smooth-scroll";

/** Страница раздела: заголовок из-под маски, подзаголовок, содержимое по очереди поднимается. */
export function Page({
  testId,
  title,
  lead,
  children,
  as = "div",
  onSubmit,
  actions,
}: {
  testId: string;
  title: string;
  lead: string;
  children: ReactNode;
  as?: "div" | "form";
  onSubmit?: (e: FormEvent) => void;
  actions?: ReactNode;
}) {
  const Tag = as;
  const { ref } = useSmoothScroll<HTMLDivElement>();
  return (
    <div ref={ref} className="h-full overflow-y-auto">
      <Tag data-testid={testId} onSubmit={onSubmit} className="stagger mx-auto max-w-[73rem] space-y-6 px-6 py-12 [&>*]:anim-rise">
        <div className="flex items-end gap-4">
          <div className="flex-1">
            <MaskedHeading text={title} className="text-3xl font-semibold tracking-tight" />
            <p className="mt-2 text-sm text-muted-foreground">{lead}</p>
          </div>
          {actions}
        </div>
        {children}
      </Tag>
    </div>
  );
}
