import { ActionMenu } from './ActionMenu';

export type AppMenuItem = { label: string; onSelect?: () => void; disabled?: boolean; divider?: boolean };

// The ☰ menu: everything that used to sit on the left rail or in the project pane's File menu.
export const AppMenu = ({ items }: { items: AppMenuItem[] }) => <ActionMenu label="☰" accessibleLabel="Menu" items={items} />;

// Navigates like a link, so the artifact's link handling applies (it serves Eddy inside one page).
export const followLink = (href: string) => { const link = document.createElement('a'); link.href = href; document.body.append(link); link.click(); link.remove(); };
