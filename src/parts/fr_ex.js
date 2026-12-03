/* Example for the Data File Explorer: a small, made-up orders file with problems put in on purpose. Generic data only. */
(function (root) {
  root.DFR_EXAMPLE = function () {
    const names = ['Avery Stone', 'Jordan Lee', 'Riley Chen', 'Morgan Diaz', 'Casey Patel', 'Taylor Brooks', 'Jamie Fox', 'Drew Park'];
    const regions = ['North', 'South', 'East', 'West'], status = ['Shipped', 'Open', 'Cancelled'];
    const L = ['Order ID,Customer Name,Order Date,Status,Amount,Sales Region,Postal Code,Email'];
    const pad = n => String(n).padStart(2, '0');
    for (let i = 0; i < 240; i++) {
      const id = 1001 + i, d = new Date(Date.UTC(2026, 0, 1 + (i % 150)));
      let date = d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
      if (i % 37 === 5) date = pad(d.getUTCDate()) + '/' + pad(d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();   // another format
      if (i === 120) date = '2026-02-30';
      if (i === 200) date = '9999-12-31';
      let amount = ((i * 73) % 900 + 10.5).toFixed(2);
      if (i === 17) amount = '"$1,250.00"';
      if (i === 64) amount = 'N/A';
      if (i === 150) amount = '98000.00';
      let region = regions[i % 4];
      if (i % 29 === 3) region = region.toLowerCase();
      if (i % 31 === 7) region = region + ' ';
      const name = names[i % names.length] + (i === 42 ? '  ' : '');
      const zip = ['02134', '94105', '10001', '73301', '60601'][i % 5];
      const email = i % 11 === 0 ? '' : names[i % names.length].toLowerCase().replace(' ', '.') + '@example.com';
      L.push([id, name, date, status[i % 3], amount, region, zip, email].join(','));
      if (i === 90) L.push(L[L.length - 1]);                     // an exact copy
      if (i === 180) L.push([id + 5000, 'Sam Rivera, Jr.', date, 'Open', '12.00', 'East', '02134', ''].join(','));   // comma not quoted
    }
    return L.join('\r\n') + '\r\n';
  };
  if (typeof module !== 'undefined') module.exports = root.DFR_EXAMPLE;
})(typeof window !== 'undefined' ? window : globalThis);
