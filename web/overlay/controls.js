import { html, useCallback, useEffect, useState } from '/_fusen/vendor/htm-preact.js';
import {
  ChangesPill,
  CommentList,
  Dock,
  Hint,
  MoreMenu,
  PeopleList,
  Toast,
  Toolbar,
  UnpublishedPill,
  useBarDrag,
} from './bar.js';
import { IS_REPLACED_PHONE, SITE } from './api.js';
import { useDismissOnPressOutside, useOverview, usePublishedPrint, useSharingState } from './hooks.js';
import { PagesPalette } from './palette.js';
import { publishedNow } from './published.js';
import { SharePanel, useSharing } from './share.js';
import { agentStatus, barTools, commentHint, isSiteOnBar, menuRows, spotNote } from './state.js';
import { Sheet } from './thread.js';
import { UpdateCard, UpdateDetails, updateToastOf, useUpdate } from './update.js';
import { ERROR_TOAST_MS, NOBODY } from './util.js';

function toolControls({ app, owner, setMenuByKey }) {
  const { ui, dispatch, numbered, isUnread, data, viewer } = app;
  const togglePanel = (panel) => dispatch({ type: 'togglePanel', panel });
  return {
    pages: owner?.pages,
    site: isSiteOnBar(viewer) ? SITE : '',
    comment: {
      isOn: ui.mode === 'comment',
      onClick: () => dispatch({ type: 'mode', mode: ui.mode === 'comment' ? 'browse' : 'comment' }),
    },
    share: owner?.share,
    list: {
      isOpen: ui.panel === 'list',
      open: numbered.filter(({ thread }) => thread.status !== 'resolved').length,
      unread: numbered.filter(({ thread }) => isUnread(thread)).length,
      onClick: () => togglePanel('list'),
    },
    more: {
      isOpen: ui.panel === 'menu',
      hasNews: owner?.canUpdate,
      onClick: (event) => {
        setMenuByKey(event.detail === 0);
        togglePanel('menu');
      },
    },
    people: {
      list: data.people ?? NOBODY,
      isOpen: ui.panel === 'people',
      onClick: () => togglePanel('people'),
    },
  };
}

const youOf = ({ viewer }) => ({ key: 'you', role: viewer === 'guest' ? 'guest' : 'owner' });

function menuControls({ app, owner }) {
  const { dispatch, theme, guest } = app;
  return {
    ...owner?.menu,
    isDark: theme.isDark,
    onTheme: theme.toggle,
    onFold: () => dispatch({ type: 'toggleToolbar' }),
    name: guest?.name,
    onRename: guest?.rename,
  };
}

function sheetPop(app) {
  const { ui, dispatch, numbered, look, guest, actions, isPhone, frame } = app;
  const open = numbered.find(({ thread }) => thread.id === ui.openId);
  if (!isPhone || (open === undefined && ui.composer === null)) {
    return null;
  }
  const sheet = { isFolded: ui.isSheetFolded, onFold: () => dispatch({ type: 'toggleSheet' }) };
  return {
    key: 'sheet',
    wide: true,
    content: html`<${Sheet} open=${open} composer=${ui.composer} look=${look} guest=${guest} actions=${actions} sheet=${sheet}
      spotNote=${open && spotNote(open.thread, frame.spots)} onClose=${() => dispatch({ type: 'closePopovers' })} />`,
  };
}

function panelPop({ app, owner, isMenuByKey }) {
  const { ui, dispatch, data, numbered, look, isUnread, viewer, frame } = app;
  const close = () => dispatch({ type: 'closePanel' });
  const panels = {
    list: () => html`<${CommentList} numbered=${numbered} tab=${ui.listTab} look=${look} isUnread=${isUnread} spots=${frame.spots}
      onTab=${(tab) => dispatch({ type: 'listTab', tab })} onGoto=${(id) => dispatch({ type: 'goto', id })} />`,
    menu: () => html`<${MoreMenu} rows=${menuRows(viewer, { canUpdate: owner?.canUpdate, hasSite: Boolean(SITE) })}
      menu=${menuControls({ app, owner })} isByKeyboard=${isMenuByKey} onClose=${close} />`,
    update: () => owner?.updatePanel,
    updateDetails: () => owner?.detailsPanel,
    share: () => owner?.sharePanel,
    people: () => html`<${PeopleList} people=${data.people ?? NOBODY} you=${youOf(app)} />`,
  };
  const content = ui.panel && panels[ui.panel]?.();
  return content ? { key: `panel:${ui.panel}`, content } : sheetPop(app);
}

export function changesPill(frame) {
  if (frame.changes.count === 0) {
    return null;
  }
  return html`<${ChangesPill} changes=${frame.changes} onNext=${() => frame.post('nextChange')}
    onDismiss=${() => frame.post('dismissChanges')} />`;
}

// A phone whose link a new code replaced says so for as long as it is on the page.
const REPLACED_PHONE_TOAST = { text: 'This phone link was replaced. Scan the new code to keep owner controls.' };

function notices(app, owner) {
  const { ui, frame, toaster, isPhone, data, serverVersion } = app;
  const isHinting = ui.mode === 'comment' && ui.composer === null;
  const pill = owner ? owner.pill : changesPill(frame);
  const updateToast = updateToastOf({
    own: owner?.updateToast,
    isReplaced: serverVersion.isChanged,
    serverLost: data.serverLost,
  });
  return [
    isHinting && {
      key: 'hint',
      content: html`<${Hint} text=${commentHint(isPhone)} />`,
    },
    pill && { key: 'pill', content: pill },
    toaster.toast && {
      key: `toast:${toaster.toast.key}`,
      content: html`<${Toast} toast=${toaster.toast} onDone=${toaster.dismiss} />`,
    },
    updateToast && { key: 'update', content: html`<${Toast} toast=${updateToast} />` },
    IS_REPLACED_PHONE && { key: 'replaced', content: html`<${Toast} toast=${REPLACED_PHONE_TOAST} />` },
  ];
}

export function Controls({ app, owner }) {
  const { viewer, ui, dispatch, data } = app;
  const [isMenuByKey, setMenuByKey] = useState(false);
  const drag = useBarDrag(app.spot, app.keepSpot, app.onBox);
  const closePanel = useCallback(() => dispatch({ type: 'closePanel' }), [dispatch]);
  useDismissOnPressOutside(drag.dock, ui.panel !== null, closePanel);
  const status = viewer === 'guest' ? undefined : agentStatus(data.agent, data.threads, data.serverLost);
  const bar = html`<${Toolbar} tools=${barTools(viewer, ui.isFolded)} controls=${toolControls({ app, owner, setMenuByKey })}
    status=${status} isFolded=${ui.isFolded} drag=${drag} onUnfold=${() => dispatch({ type: 'toggleToolbar' })} />`;
  const pops = [panelPop({ app, owner, isMenuByKey }), ...notices(app, owner)];
  return html`<${Dock} drag=${drag} bar=${bar} pops=${pops} cover=${owner?.palette} />`;
}

function usePublished({ app, remember }) {
  const { frame, toaster } = app;
  return useCallback(
    async (number) => {
      const picture = await frame.takePicture();
      try {
        if (picture) {
          remember(number, picture);
        }
      } catch (error) {
        toaster.flash(`Published, but couldn't remember this version: ${error.message}`, ERROR_TOAST_MS);
      }
    },
    [frame, toaster, remember],
  );
}

function ownerPill({ app, sharing, published }) {
  const { version, unpublished, held } = published;
  const { ui, frame } = app;
  if (ui.panel === 'share') {
    return null;
  }
  if (version === null || (unpublished === null && held === 0)) {
    return changesPill(frame);
  }
  if (unpublished === 0 && held === 0) {
    return null;
  }
  return html`<${UnpublishedPill} waiting=${{ unpublished, held }} version=${version} isBusy=${sharing.busy === 'publish'}
    hasMarks=${frame.changes.count > 0} onNext=${() => frame.post('nextChange')} onPublish=${sharing.publishUpdate} />`;
}

const NO_OVERVIEW = { pages: [], update: null };

const onPageRemoved = ({ id, hereId, reload }) => (id === hereId ? location.reload() : reload());

function usePagesOverview({ page, threads, agent }, isListing, flash) {
  const { overview, problem, reload } = useOverview();
  useEffect(() => {
    void reload();
  }, [reload, threads.length, agent.state, page?.status, isListing]);
  useEffect(() => {
    if (problem) {
      flash(`Couldn't load the pages: ${problem}`, ERROR_TOAST_MS);
    }
  }, [problem, flash]);
  return { overview: overview ?? NO_OVERVIEW, reload };
}

export function OwnerControls({ app }) {
  const { ui, dispatch, data, frame, toaster } = app;
  const isListing = ui.panel === 'pages';
  const { overview, reload } = usePagesOverview(data, isListing, toaster.flash);
  const info = overview.update;
  const openDetails = useCallback(() => dispatch({ type: 'openPanel', panel: 'updateDetails' }), [dispatch]);
  const update = useUpdate({
    info,
    isReplaced: app.serverVersion.isChanged,
    serverLost: data.serverLost,
    flash: toaster.flash,
    onDetails: openDetails,
  });
  const isSharing = ui.panel === 'share';
  const { pageLoad } = frame;
  const loaded = useSharingState({ isOpen: isSharing, news: data.sharingNews, pageLoad, flash: toaster.flash });
  const published = publishedNow(loaded.state, frame.changes.unpublished, data.threads);
  const remember = usePublishedPrint({
    version: published.version,
    isChanged: loaded.state?.changed ?? null,
    post: frame.post,
  });
  const onPublished = usePublished({ app, remember });
  const onNeedsCheck = useCallback(() => dispatch({ type: 'openPanel', panel: 'share' }), [dispatch]);
  const sharing = useSharing(loaded, {
    pageLoad,
    source: frame.source,
    flash: toaster.flash,
    onPublished,
    onNeedsCheck,
  });
  const close = () => dispatch({ type: 'closePanel' });
  const owner = {
    share: {
      ...published,
      isOpen: isSharing,
      onClick: () => dispatch({ type: 'togglePanel', panel: 'share' }),
    },
    sharePanel: html`<${SharePanel} sharing=${sharing} unpublished=${published.unpublished} held=${published.held} flash=${toaster.flash} onClose=${close} />`,
    pages: {
      title: data.page?.title ?? '',
      isOpen: isListing,
      onClick: () => dispatch({ type: 'togglePanel', panel: 'pages' }),
    },
    palette:
      isListing &&
      html`<${PagesPalette} overview=${overview} hereId=${data.page?.id} room=${app.room} onClose=${close}
        onOpen=${(item) => {
          window.open(item.url, '_blank', 'noopener');
          toaster.flash('Opened in a new tab');
        }}
        onRemoved=${(id) => onPageRemoved({ id, hereId: data.page?.id, reload })} />`,
    pill: ownerPill({ app, sharing, published }),
    canUpdate: update.canUpdate,
    updateToast: update.toast,
    updatePanel: html`<${UpdateCard} info=${info} onNotNow=${close}
      onUpdate=${() => {
        close();
        void update.start();
      }} />`,
    detailsPanel: update.failure && html`<${UpdateDetails} failure=${update.failure} onClose=${close} />`,
    menu: {
      latest: info?.latest,
      onUpdate: () => dispatch({ type: 'openPanel', panel: 'update' }),
    },
  };
  return html`<${Controls} app=${app} owner=${owner} />`;
}
