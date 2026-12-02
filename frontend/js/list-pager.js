const number = new Intl.NumberFormat('pt-BR');

export function createListPager(label, pageSize, render, expandedSize = null) {
    const controls = document.createElement('nav');
    controls.className = 'list-pager';
    controls.setAttribute('aria-label', label);
    controls.hidden = true;

    const range = document.createElement('span');
    range.setAttribute('role', 'status');
    const previous = document.createElement('button');
    previous.type = 'button';
    previous.textContent = 'Anterior';
    const next = document.createElement('button');
    next.type = 'button';
    next.textContent = expandedSize ? 'Próxima' : 'Mostrar mais';
    controls.append(range, previous, next);
    const toggle = expandedSize ? document.createElement('button') : null;

    let items = [];
    let page = 0;
    let size = pageSize;

    function showPage(requestedPage) {
        const lastPage = Math.max(0, Math.ceil(items.length / size) - 1);
        const canResize = toggle && items.length > pageSize;
        page = Math.max(0, Math.min(requestedPage, lastPage));
        const start = page * size;
        const end = Math.min(start + size, items.length);
        render(items.slice(start, end));
        controls.hidden = lastPage === 0 && !canResize;
        range.textContent = controls.hidden ? '' : `${number.format(start + 1)}–${number.format(end)} de ${number.format(items.length)}`;
        previous.hidden = next.hidden = lastPage === 0;
        previous.disabled = page === 0;
        next.disabled = page === lastPage;
        if (toggle) {
            toggle.hidden = !canResize;
            toggle.textContent = size === pageSize ? 'Exibir mais' : 'Exibir menos';
        }
    }

    if (toggle) {
        toggle.type = 'button';
        controls.append(toggle);
        toggle.addEventListener('click', () => {
            const first = page * size;
            size = size === pageSize ? expandedSize : pageSize;
            showPage(Math.floor(first / size));
        });
    }

    previous.addEventListener('click', () => {
        showPage(page - 1);
        if (previous.disabled) next.focus();
    });
    next.addEventListener('click', () => {
        showPage(page + 1);
        if (next.disabled) previous.focus();
    });

    return {
        controls,
        setItems(nextItems, index = -1) {
            items = nextItems;
            showPage(index < 0 ? page : Math.floor(index / size));
        }
    };
}
