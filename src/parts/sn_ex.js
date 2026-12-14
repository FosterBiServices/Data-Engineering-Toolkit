/* Python Snippets: the example the page opens with (generic orders and customers). */
window.SNIP_EX = function (N) {
  const c = N.blank();
  c.task = 'merge'; c.lib = 'pandas';
  c.a = { name: 'orders', head: 'order_id,customer_id,order_date,amount,status,sales_region' };
  c.b = { name: 'customers', head: 'customer_id,customer_name,tier,sales_region' };
  c.merge.keys = [{ l: 'customer_id', r: 'customer_id' }]; c.merge.bring = ['customer_name', 'tier']; c.merge.out = 'orders_customers';
  c.group.by = ['sales_region']; c.group.measures = [{ col: 'amount', fn: 'sum', name: 'total_amount' }, { col: 'order_id', fn: 'nunique', name: 'orders' }, { col: 'customer_id', fn: 'nunique', name: 'customers' }];
  c.group.sort = { name: 'total_amount', desc: true };
  c.ri.keys = [{ l: 'customer_id', r: 'customer_id' }];
  c.types.cols = [{ name: 'order_id', type: 'text', req: true, on: true }, { name: 'customer_id', type: 'text', req: true, on: true }, { name: 'order_date', type: 'date', req: true, on: true },
    { name: 'amount', type: 'decimal', req: false, on: true }, { name: 'status', type: 'text', req: false, on: true }, { name: 'sales_region', type: 'text', req: false, on: true }];
  return c;
};
