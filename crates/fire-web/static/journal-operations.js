import {ledgerLabel} from "./bond-ui-common.js";

export function createJournalOperations({api, row, refresh}) {
  const rows = document.querySelector("#operation-rows");
  const more = document.querySelector("#operation-more");
  const status = document.querySelector("#operation-list-status");
  const dialog = document.querySelector("#operation-reverse");
  const confirm = document.querySelector("#operation-reverse-submit");
  const error = document.querySelector("#operation-reverse-status");
  let generation = 0, lastId, selected, trigger, busy = false;

  function report(message = "", failed = false) {
    status.textContent = message;
    status.toggleAttribute("data-error", failed);
  }
  function entry(o) {
    const title = document.createElement("div");
    title.className = "stack";
    const text = document.createElement("span");
    text.textContent = ledgerLabel(o.label) + (o.is_compensation ? " (компенсация)" : o.reversed ? " (отменено)" : "");
    title.append(text);
    if (o.can_reverse) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = "Отменить операцию";
      button.dataset.reverseOperation = o.id;
      button.addEventListener("click", () => {
        selected = o.id;
        trigger = button;
        document.querySelector("#operation-reverse-label").textContent = ledgerLabel(o.label);
        error.textContent = "";
        dialog.showModal();
      });
      title.append(button);
    }
    const result = row([
      o.happened_on.split("-").reverse().join("."),
      title,
      o.entries.map(e => ledgerLabel(e.label) + " " + e.amount + " " + e.currency).join(" · "),
    ]);
    result.dataset.operationId = o.id;
    return result;
  }
  function append(items) {
    rows.append(...items.map(entry));
    lastId = items.at(-1)?.id;
    more.hidden = items.length < 200;
    more.disabled = false;
  }
  function replace(items) {
    generation++;
    rows.replaceChildren();
    report();
    append(items);
  }
  function clear() {
    replace([]);
    if (dialog.open) dialog.close();
    selected = null;
    trigger = null;
  }

  more.addEventListener("click", async () => {
    if (!lastId || more.disabled) return;
    more.disabled = true;
    const token = generation;
    try {
      const page = await api("/operations?before=" + encodeURIComponent(lastId));
      if (token !== generation) return;
      append(page);
      report(page.length ? "Загружено более ранних операций: " + page.length + "." : "Это все операции.");
    } catch (reason) {
      if (token === generation) {
        report("Не удалось загрузить ранние операции: " + reason.message, true);
        more.disabled = false;
      }
    }
  });

  dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
  dialog.addEventListener("close", () => {
    if (trigger?.isConnected) trigger.focus();
    selected = null;
    trigger = null;
  });
  const close = document.querySelector("#operation-reverse-cancel");
  close.addEventListener("click", () => dialog.close());
  confirm.addEventListener("click", async () => {
    if (!selected || busy) return;
    busy = true;
    confirm.disabled = close.disabled = true;
    error.textContent = "";
    try {
      await api("/operations/" + encodeURIComponent(selected) + "/reverse", {confirm:true});
      dialog.close();
      try {
        await refresh();
        report("Операция отменена. Если нужно, запишите верную операцию в обычной форме.");
      } catch {
        report("Операция отменена. Обновите страницу для получения свежего журнала.");
      }
    } catch (reason) {
      error.textContent = reason.message + " Если подтверждение не пришло, можно повторить отмену.";
    } finally {
      busy = false;
      confirm.disabled = close.disabled = false;
    }
  });

  return {replace,clear};
}
