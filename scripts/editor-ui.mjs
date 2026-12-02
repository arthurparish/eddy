// Browser-check helpers for the editor shell. Each returns an expression for page.evaluate.

// Chooses an item from the title bar's ☰ menu. Evaluates to false, leaving the menu closed, while the item is missing or
// disabled, so a check can wait on it.
export const menuItem = label => `(()=>{const trigger=document.querySelector('.editor-titlebar [aria-label=Menu]');if(!trigger)return false;
  if(!document.querySelector('.action-menu[aria-label=Menu]'))trigger.click();
  const item=[...document.querySelectorAll('.action-menu[aria-label=Menu] button')].find(b=>b.textContent===${JSON.stringify(label)});
  if(!item||item.disabled){if(document.querySelector('.action-menu[aria-label=Menu]'))trigger.click();return false;}
  item.click();return true;})()`;

// True while the named editor dialog (Versions, Media library, Audio & speech) is open.
export const dialogOpen = title => `[...document.querySelectorAll('.editor-dialog-backdrop:not([hidden]) .editor-dialog h2')].some(h=>h.textContent===${JSON.stringify(title)})`;

// Closes the named editor dialog if it is open.
export const closeDialog = title => `document.querySelector('.editor-dialog-backdrop:not([hidden]) [aria-label=${JSON.stringify('Close ' + title)}]')?.click()`;
