import React, { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { HomeWidgetId } from '../../../shared/workspace';
import { WIDGET_GROUPS, WIDGETS } from './widgets';

export interface WidgetCatalogueProps {
    /** Widgets this person may add (access + company flags), in registry order. */
    available: readonly HomeWidgetId[];
    /** Ids already on the home. */
    placed: ReadonlySet<HomeWidgetId>;
    onAdd: (id: HomeWidgetId) => void;
    onClose: () => void;
    /** Phone / narrow screens: the panel is a drawer over the grid. */
    drawer?: boolean;
}

/** The "Add a widget" panel: grouped by workflow, searchable, Add / Added per row. */
export const WidgetCatalogue: React.FC<WidgetCatalogueProps> = ({ available, placed, onAdd, onClose, drawer }) => {
    const [query, setQuery] = useState('');
    const groups = useMemo(() => {
        const q = query.trim().toLowerCase();
        return WIDGET_GROUPS.map(group => ({
            group,
            items: available
                .map(id => WIDGETS[id])
                .filter(def => def.group === group)
                .filter(def => !q || def.title.toLowerCase().includes(q) || def.description.toLowerCase().includes(q)),
        })).filter(g => g.items.length > 0);
    }, [available, query]);

    return (
        <aside className={`hw-catalogue${drawer ? ' is-drawer' : ''}`} aria-label="Add a widget">
            <div className="hw-catalogue-head">
                <div className="hw-catalogue-title-row">
                    <span className="hw-catalogue-title">Add a widget</span>
                    <button type="button" className="hw-icon-button" onClick={onClose} aria-label="Close widget catalogue"><X size={15} aria-hidden="true" /></button>
                </div>
                <label className="hw-catalogue-search">
                    <Search size={13} aria-hidden="true" />
                    <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search widgets" aria-label="Search widgets" />
                </label>
            </div>
            <div className="hw-catalogue-body">
                {groups.length === 0 && <p className="hw-catalogue-empty">No widget matches “{query}”.</p>}
                {groups.map(({ group, items }) => (
                    <div key={group} className="hw-catalogue-group">
                        <div className="hw-catalogue-group-label">{group}</div>
                        {items.map(def => {
                            const added = placed.has(def.id);
                            return (
                                <div key={def.id} className={`hw-catalogue-item${added ? ' is-added' : ''}`}>
                                    <div className="hw-catalogue-item-text">
                                        <div className="hw-catalogue-item-title">{def.title}</div>
                                        <div className="hw-catalogue-item-desc">{def.description}</div>
                                    </div>
                                    {added
                                        ? <span className="hw-catalogue-added">Added</span>
                                        : <button type="button" className="hw-button-secondary" onClick={() => onAdd(def.id)} aria-label={`Add ${def.title}`}>Add</button>}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
        </aside>
    );
};
