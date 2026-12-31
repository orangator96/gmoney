/** The Settings page: its title, the strip of sections, and the chosen section. */
import { useContext, useEffect, useRef } from "react";
import { useCanEdit, useIsOwner } from "../access.ts";
import { AiSettings } from "../AISettings.tsx";
import { ApiTokensSettings } from "../ApiTokensSettings.tsx";
import type { State } from "../api.ts";
import { UserContext } from "../auth.ts";
import { BackupsSettings } from "../Backups.tsx";
import { Categories } from "../Categories.tsx";
import { DownloadsSettings } from "../Downloads.tsx";
import { HouseholdsCard } from "../Households.tsx";
import { PHONE, useMedia } from "../layout.ts";
import { PayeesView } from "../payees/PayeesView.tsx";
import { PeopleSettings } from "../PeopleSettings.tsx";
import { linkProps, type SettingsSection } from "../route.ts";
import { SignInSettings } from "../SignInSettings.tsx";
import { cn } from "../ui/cn.ts";
import { BanksSection } from "./BanksSection.tsx";
import { DebugBundle } from "./DebugBundle.tsx";
import { SETTINGS_SECTIONS } from "./sections.ts";

type Notify = (t: string, k?: "info" | "error" | "done" | "trouble", undo?: string) => void;

export function SettingsPage({ state, notify, reload, pickFile, section, setSection, onAccountDetails, id, selectPayee, payeeTransactions }: { state: State; notify: Notify; reload: () => Promise<void>; pickFile: () => void; section: SettingsSection; setSection: (s: SettingsSection, replace?: boolean) => void; onAccountDetails: (id: string) => void; /** The payee or category the address names. */ id?: string; selectPayee: (id: string | undefined) => void; payeeTransactions: (payee: { id: string; name: string }) => void }) {
  const serverOwner = !!useContext(UserContext)?.serverOwner;
  const canEdit = useCanEdit();
  const owner = useIsOwner();
  const phone = useMedia(PHONE);
  const strip = useRef<HTMLElement>(null);
  // Some sections aren't for everyone; anyone else at such an address goes to Settings.
  const allowed = (id: SettingsSection) => (id === "people" ? serverOwner : true);
  useEffect(() => {
    if (!allowed(section)) setSection("banks", true);
  }, [section, serverOwner, owner]);
  // On a phone the strip scrolls sideways, and starts with the chosen tab in view.
  useEffect(() => {
    const at = strip.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (strip.current && at) strip.current.scrollLeft = at.offsetLeft - strip.current.offsetLeft - 4;
  }, [section, phone, serverOwner]);

  return (
    <section className="tw:flex tw:flex-col tw:gap-6 tw:text-sm">
      <div className="tw:flex tw:flex-col tw:gap-4">
        {/* The phone's bar already says where this is. */}
        <h1 className={cn("tw:m-0 tw:text-xl tw:font-bold", phone && "sr-only")}>Settings</h1>
        <nav
          ref={strip}
          className={cn("tw:flex tw:max-w-full tw:gap-1 tw:rounded-lg tw:border tw:border-solid tw:border-border tw:bg-sidebar tw:p-px", phone ? "tw:overflow-x-auto" : "tw:flex-wrap")}
          aria-label="Settings sections"
        >
          {SETTINGS_SECTIONS.filter((t) => allowed(t.id)).map((t) => (
            <a
              key={t.id}
              aria-current={section === t.id ? "page" : undefined}
              className="tw:flex tw:h-[30px] tw:flex-none tw:items-center tw:rounded-md tw:px-[10px] tw:font-medium tw:whitespace-nowrap tw:text-muted-foreground tw:no-underline tw:hover:bg-accent tw:hover:text-foreground tw:aria-[current=page]:bg-primary tw:aria-[current=page]:font-semibold tw:aria-[current=page]:text-primary-foreground tw:pointer-coarse:h-[42px]"
              {...linkProps({ kind: "settings", section: t.id }, () => setSection(t.id))}
            >
              {t.label}
            </a>
          ))}
        </nav>
      </div>
      {section === "payees" && <PayeesView seq={state.seq} notify={notify} reload={reload} selected={id} onSelect={selectPayee} onTransactions={payeeTransactions} />}
      {/* Payees uses the whole width, for its details beside the list; the rest read better narrower. */}
      <div className={cn("tw:flex tw:max-w-[880px] tw:flex-col tw:gap-6", section === "payees" && "tw:hidden")}>
        {section === "banks" && <BanksSection state={state} notify={notify} reload={reload} pickFile={pickFile} onAccountDetails={onAccountDetails} />}
        {section === "categories" && <Categories seq={state.seq} notify={notify} reload={reload} highlight={id} suggested={state.reviewCounts.categoryChanges} />}
        {section === "ai" && <AiSettings notify={notify} manageTokens={() => setSection("access")} showGlen={!state.sources.some((s) => s.last_error) && state.sources.length + state.fileAccounts.length > 0} />}
        {section === "access" && (
          <>
            <SignInSettings notify={notify} />
            <ApiTokensSettings notify={notify} connectAssistant={() => setSection("ai")} />
          </>
        )}
        {section === "households" && <HouseholdsCard notify={notify} />}
        {section === "people" && serverOwner && <PeopleSettings notify={notify} />}
        {section === "backups" && (
          <div className="tw:flex tw:flex-col tw:gap-8">
            {(serverOwner || owner) && <BackupsSettings notify={notify} />}
            <DownloadsSettings notify={notify} accounts={state.accounts} closedAccounts={state.closedAccounts ?? []} />
          </div>
        )}
        {section === "help" && (owner ? <DebugBundle notify={notify} /> : <p className="tw:m-0 tw:text-muted-foreground">Only an owner of this household can make a debug bundle.</p>)}
      </div>
    </section>
  );
}
