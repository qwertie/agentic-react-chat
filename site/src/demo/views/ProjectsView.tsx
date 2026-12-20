import { reactive, type ArcViewModel, type ThreadMeta } from 'agentic-react-chat';
import { useRef, type PointerEvent } from 'react';

import { ChatPane, ViewShell, type DemoViewProps } from './view-parts.js';

/** The demo's projects. A conversation belongs to the project of its working folder
 *  (`ThreadMeta.workingFolder`), which new conversations inherit, or else to the first. */
export const PROJECTS = [
    { name: 'Project Apple', folder: '/projects/apple', color: '#ef4444' },
    { name: 'Project Barbarosa', folder: '/projects/barbarosa', color: '#f59e0b' },
    { name: 'Project Charlie', folder: '/projects/charlie', color: '#10b981' },
] as const;

export type Project = (typeof PROJECTS)[number];

/** Gets the project of a conversation's working folder. */
export function getProject(folder: string | undefined): Project {
    return PROJECTS.find(project => project.folder === folder) ?? PROJECTS[0];
}

/** Projects along the top, the selected conversation in the middle, and the project's
 *  conversations at the right in a dock that magnifies what is under the pointer. */
export const ProjectsView = reactive(function ProjectsView(p: DemoViewProps) {
    const vm = p.vm;
    const thread = vm.active;
    const project = getProject(thread?.workingFolder);
    const metas = vm.catalog.threads.filter(meta => getProject(meta.workingFolder) === project);
    return (
        <ViewShell className="demo-projects">
            <nav className="demo-project-bar" aria-label="Projects">
                {PROJECTS.map(item => (
                    <button key={item.folder} type="button" aria-pressed={item === project}
                        className={item === project ? 'demo-project is-current' : 'demo-project'}
                        style={{ ['--project-color' as string]: item.color }}
                        onClick={() => void openProject(vm, item)}>
                        <i aria-hidden="true" />
                        {item.name}
                    </button>
                ))}
            </nav>
            <div className="demo-projects-main">
                <section className="demo-projects-chat">
                    {thread && <ChatPane thread={thread} gate={p.gate} placeholder={p.placeholder} />}
                </section>
                <DockThreadList vm={vm} metas={metas} project={project} activeId={vm.activeId} />
            </div>
        </ViewShell>
    );
});

/** Selects the latest conversation of `project`, or starts one. */
async function openProject(vm: ArcViewModel, project: Project) {
    const latest = vm.catalog.threads.find(meta => getProject(meta.workingFolder) === project);
    await (latest ? vm.select(latest.id) : vm.newThread({ workingFolder: project.folder }));
}

/** A custom list of conversations, built from `ArcViewModel.catalog` rather than ARC's
 *  `ThreadList`: items swell like icons in a dock as the pointer nears them. */
function DockThreadList(p: { vm: ArcViewModel; metas: readonly ThreadMeta[]; project: Project; activeId?: string }) {
    const listRef = useRef<HTMLDivElement>(null);
    return (
        <div className="demo-dock" ref={listRef} style={{ ['--project-color' as string]: p.project.color }}
            onPointerMove={magnify} onPointerLeave={unmagnify}>
            <button type="button" className="demo-dock-item demo-dock-new"
                onClick={() => void p.vm.newThread({ workingFolder: p.project.folder })}>
                <span className="demo-dock-icon" aria-hidden="true">+</span>
                <span className="demo-dock-text"><span className="demo-dock-title">New chat</span></span>
            </button>
            {p.metas.map(meta => (
                <button key={meta.id} type="button" title={meta.title} aria-current={meta.id === p.activeId}
                    className={meta.id === p.activeId ? 'demo-dock-item is-current' : 'demo-dock-item'}
                    onClick={() => void p.vm.select(meta.id)}>
                    <span className="demo-dock-icon" aria-hidden="true">{getInitials(meta.title)}</span>
                    <span className="demo-dock-text">
                        <span className="demo-dock-title">{meta.title}</span>
                        {meta.preview && <span className="demo-dock-preview">{meta.preview}</span>}
                    </span>
                </button>
            ))}
            {p.metas.length === 0 && <p className="demo-dock-empty">No conversations in {p.project.name} yet.</p>}
        </div>
    );

    /** Scales each item by its distance from the pointer, through the CSS variable `--mag`, and
     *  moves it down by the growth of the items above it (`--shift`), with transforms, so that
     *  nothing is laid out again. The distance is to where the item would be unmagnified, so that
     *  items don't chase the pointer as they grow. */
    function magnify(event: PointerEvent) {
        const list = listRef.current!;
        const y = event.clientY - list.getBoundingClientRect().top + list.scrollTop - DOCK_PADDING;
        let growthAbove = 0;
        getItems().forEach((item, i) => {
            const distance = Math.abs(y - (i * DOCK_PITCH + DOCK_ITEM_HEIGHT / 2));
            const nearness = Math.max(0, 1 - distance / MAGNIFY_RANGE);
            const scale = 1 + MAGNIFY_GAIN * nearness * nearness;
            const growth = (scale - 1) * DOCK_ITEM_HEIGHT;
            item.style.setProperty('--mag', scale.toFixed(3));
            item.style.setProperty('--shift', `${(growthAbove + growth / 2).toFixed(1)}px`);
            growthAbove += growth;
        });
    }

    function unmagnify() {
        for (const item of getItems()) {
            item.style.removeProperty('--mag');
            item.style.removeProperty('--shift');
        }
    }

    function getItems() {
        return listRef.current?.querySelectorAll<HTMLElement>('.demo-dock-item') ?? [];
    }
}

// The unmagnified layout of the dock (in demo.css)
const DOCK_PADDING = 10;
const DOCK_ITEM_HEIGHT = 44;
const DOCK_PITCH = DOCK_ITEM_HEIGHT + 6;
const MAGNIFY_RANGE = 120;
const MAGNIFY_GAIN = 0.45;

function getInitials(title: string): string {
    const words = title.match(/[\p{L}\p{N}]+/gu) ?? ['?'];
    return words.slice(0, 2).map(word => word[0]!.toUpperCase()).join('');
}
