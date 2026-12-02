const laboratoryDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });

export function filterHistoryPeriod(orders, period, today = new Date()) {
    if (period === 'all') return orders;
    const end = laboratoryDate.format(today);
    const firstDay = new Date(`${end}T00:00:00Z`);
    firstDay.setUTCDate(firstDay.getUTCDate() - (Number(period) - 1));
    const start = firstDay.toISOString().slice(0, 10);
    return orders.filter(order => {
        const requested = String(order.data_pedido).slice(0, 10);
        return requested >= start && requested <= end;
    });
}
