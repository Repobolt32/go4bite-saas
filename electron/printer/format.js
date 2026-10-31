function formatDateTime(iso) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function money(n) {
  return Number(n || 0).toFixed(2);
}

function row(label, value, width = 48) {
  const valueWidth = 12;
  const labelWidth = Math.max(1, width - valueWidth);
  const l = label.length > labelWidth ? label.slice(0, labelWidth) : label.padEnd(labelWidth);
  return `${l}${String(value).padStart(valueWidth)}`;
}

module.exports = { formatDateTime, money, row };
