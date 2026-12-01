type Confirm = (message: string) => boolean | Promise<boolean>;
let confirm: Confirm = message => window.confirm(message);
/** Hosts that refuse native dialogs (the artifact frame) supply their own confirmation. */
export const setConfirmAction = (value: Confirm) => { confirm = value; };
export const confirmAction = async (message: string) => confirm(message);
