/**
 * OpenUI for LVGL: protocol core and reconciler.
 *
 * Reads the line protocol of PROTOCOL.md, validates every operation against
 * the configured limits, and applies it to a pool of nodes that own native
 * LVGL widgets. An operation either applies completely or is rejected with an
 * ERR line; the tree is valid after every line.
 */
#include "oui_internal.h"
#include "src/core/lv_group_private.h"
#include "src/misc/lv_ll.h"

#include <string.h>

struct oui_ui {
    oui_config_t cfg;
    oui_node_t *nodes;       /* pool of cfg.max_nodes slots */
    oui_tok_t *toks;         /* token scratch for one line */
    int max_toks;
    char *line;              /* accumulates bytes from oui_feed() */
    size_t line_len;
    bool line_overflow;      /* dropping the rest of an overlong line */
    char *work;              /* copy target for oui_handle_line() */
    char *out;               /* outgoing line buffer */
    size_t out_cap;
    lv_obj_t **focus_buf;    /* scratch for focus ordering */
    int focus_cap;
    oui_node_t *roots;       /* first node mounted directly in cfg.parent */
    oui_node_t *pending_head, *pending_tail;
    uint32_t seq;            /* last event sequence number sent */
    bool busy;               /* inside a line or an event: refuse re-entry */
    bool quiet;              /* programmatic update: widget events are not user input */
    bool focus_dirty;
    char stream[12];
    oui_stats_t stats;
};

static const char *const err_names[] = {
    "ok", "syntax", "op", "id", "exists", "parent", "depth", "nodes",
    "text", "cycle", "kind", "prop", "value", "memory", "line", "busy",
};

/* ------------------------------------------------------------------ */
/* Small services                                                      */
/* ------------------------------------------------------------------ */

const oui_config_t *oui_cfg(const oui_ui_t *ui) { return &ui->cfg; }
bool oui_quiet(const oui_ui_t *ui) { return ui->quiet; }
void oui_set_quiet(oui_ui_t *ui, bool quiet) { ui->quiet = quiet; }
void oui_focus_dirty(oui_ui_t *ui) { ui->focus_dirty = true; }
const oui_stats_t *oui_get_stats(const oui_ui_t *ui) { return &ui->stats; }
const char *oui_stream_state(const oui_ui_t *ui) { return ui->stream; }

void oui_config_init(oui_config_t *cfg)
{
    memset(cfg, 0, sizeof(*cfg));
    cfg->max_nodes = 128;
    cfg->max_depth = 12;
    cfg->max_text = 256;
    cfg->max_line = 1024;
    cfg->max_options = 24;
}

static void send_line(oui_ui_t *ui, const char *s, size_t len)
{
    if(ui->cfg.send) ui->cfg.send(s, len, ui->cfg.user);
}

/* Append to the outgoing buffer, never past its end. */
typedef struct {
    char *p;
    size_t len, cap;
} outbuf_t;

static void ob_raw(outbuf_t *o, const char *s, size_t n)
{
    if(o->len + n >= o->cap) n = o->cap - 1 - o->len;
    memcpy(o->p + o->len, s, n);
    o->len += n;
    o->p[o->len] = '\0';
}

static void ob_str(outbuf_t *o, const char *s) { ob_raw(o, s, strlen(s)); }

static void ob_uint(outbuf_t *o, uint32_t v)
{
    char tmp[12];
    int i = sizeof(tmp);
    do {
        tmp[--i] = (char)('0' + v % 10);
        v /= 10;
    } while(v && i > 0);
    ob_raw(o, tmp + i, sizeof(tmp) - (size_t)i);
}

static void ob_int(outbuf_t *o, int32_t v)
{
    if(v < 0) {
        ob_raw(o, "-", 1);
        ob_uint(o, (uint32_t)(-(int64_t)v));
    }
    else ob_uint(o, (uint32_t)v);
}

/* A protocol string: quotes, with \" \\ \n \r \t and \xHH for other controls. */
static void ob_quoted(outbuf_t *o, const char *s)
{
    static const char hex[] = "0123456789abcdef";
    ob_raw(o, "\"", 1);
    for(; *s && o->len + 6 < o->cap; s++) {
        unsigned char c = (unsigned char)*s;
        char esc[4] = {'\\', 0, 0, 0};
        size_t n = 2;
        switch(c) {
            case '"': esc[1] = '"'; break;
            case '\\': esc[1] = '\\'; break;
            case '\n': esc[1] = 'n'; break;
            case '\r': esc[1] = 'r'; break;
            case '\t': esc[1] = 't'; break;
            default:
                if(c < 0x20 || c == 0x7f) {
                    esc[1] = 'x';
                    esc[2] = hex[c >> 4];
                    esc[3] = hex[c & 15];
                    n = 4;
                }
                else {
                    ob_raw(o, (const char *)&c, 1);
                    continue;
                }
        }
        ob_raw(o, esc, n);
    }
    ob_raw(o, "\"", 1);
}

static void send_err(oui_ui_t *ui, int code, const char *op, uint32_t id)
{
    outbuf_t o = {ui->out, 0, ui->out_cap};
    int idx = -code;
    ob_str(&o, "ERR ");
    ob_str(&o, idx >= 0 && idx < (int)(sizeof(err_names) / sizeof(err_names[0])) ? err_names[idx] : "unknown");
    ob_str(&o, " ");
    ob_str(&o, op);
    ob_str(&o, " ");
    ob_uint(&o, id);
    send_line(ui, o.p, o.len);
}

/* ------------------------------------------------------------------ */
/* Tokens                                                              */
/* ------------------------------------------------------------------ */

static int hexval(char c)
{
    if(c >= '0' && c <= '9') return c - '0';
    if(c >= 'a' && c <= 'f') return c - 'a' + 10;
    if(c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

/* Split a line into tokens, decoding quoted strings in place. */
static int tokenize(oui_ui_t *ui, char *s, size_t len, int *count)
{
    char *end = s + len;
    int n = 0;
    *count = 0;
    while(s < end) {
        while(s < end && *s == ' ') s++;
        if(s >= end) break;
        if(n == ui->max_toks) return OUI_E_SYNTAX;
        oui_tok_t *t = &ui->toks[n++];
        if(*s == '"') {
            char *r = s + 1, *w = s;
            t->s = w;
            t->quoted = true;
            for(;;) {
                if(r >= end) return OUI_E_SYNTAX; /* unterminated */
                char c = *r++;
                if(c == '"') break;
                if(c == '\\') {
                    if(r >= end) return OUI_E_SYNTAX;
                    char e = *r++;
                    switch(e) {
                        case '"': c = '"'; break;
                        case '\\': c = '\\'; break;
                        case 'n': c = '\n'; break;
                        case 'r': c = '\r'; break;
                        case 't': c = '\t'; break;
                        case 'x': {
                            if(end - r < 2) return OUI_E_SYNTAX;
                            int hi = hexval(r[0]), lo = hexval(r[1]);
                            if(hi < 0 || lo < 0) return OUI_E_SYNTAX;
                            c = (char)(hi * 16 + lo);
                            r += 2;
                            if(c == '\0') return OUI_E_SYNTAX; /* would cut the C string */
                            break;
                        }
                        default: return OUI_E_SYNTAX;
                    }
                }
                else if((unsigned char)c < 0x20) return OUI_E_SYNTAX; /* raw control byte */
                *w++ = c;
            }
            if(r < end && *r != ' ') return OUI_E_SYNTAX; /* "a"b */
            size_t dlen = (size_t)(w - t->s);
            if(dlen > ui->cfg.max_text) return OUI_E_TEXT;
            t->len = (uint16_t)dlen;
            *w = '\0'; /* w < r, so this never overwrites unread input */
            s = r;
        }
        else {
            t->s = s;
            t->quoted = false;
            while(s < end && *s != ' ') {
                unsigned char c = (unsigned char)*s;
                if(c <= 0x20 || c >= 0x7f || c == '"') return OUI_E_SYNTAX;
                s++;
            }
            t->len = (uint16_t)(s - t->s);
            if(s < end) *s++ = '\0';
            else *s = '\0'; /* the buffer always has room for one terminator */
        }
    }
    *count = n;
    return OUI_OK;
}

bool oui_tok_int(const oui_tok_t *t, int32_t *out)
{
    if(t->quoted || t->len == 0 || t->len > 11) return false;
    const char *p = t->s;
    bool neg = false;
    if(*p == '-') {
        neg = true;
        p++;
        if(!*p) return false;
    }
    int64_t v = 0;
    for(; *p; p++) {
        if(*p < '0' || *p > '9') return false;
        v = v * 10 + (*p - '0');
    }
    if(neg) v = -v;
    if(v < INT32_MIN || v > INT32_MAX) return false;
    *out = (int32_t)v;
    return true;
}

bool oui_tok_bool(const oui_tok_t *t, bool *out)
{
    if(t->quoted || t->len != 1 || (t->s[0] != '0' && t->s[0] != '1')) return false;
    *out = t->s[0] == '1';
    return true;
}

bool oui_tok_is(const oui_tok_t *t, const char *word)
{
    return !t->quoted && strcmp(t->s, word) == 0;
}

static bool tok_u16(const oui_tok_t *t, uint32_t lo, uint32_t *out)
{
    int32_t v;
    if(!oui_tok_int(t, &v) || v < (int32_t)lo || v > 65535) return false;
    *out = (uint32_t)v;
    return true;
}

/* ------------------------------------------------------------------ */
/* Node pool and tree                                                  */
/* ------------------------------------------------------------------ */

static oui_node_t *node_by_id(oui_ui_t *ui, uint32_t id)
{
    if(id == 0) return NULL;
    for(uint16_t i = 0; i < ui->cfg.max_nodes; i++)
        if(ui->nodes[i].id == id) return &ui->nodes[i];
    return NULL;
}

static oui_node_t *node_alloc(oui_ui_t *ui)
{
    for(uint16_t i = 0; i < ui->cfg.max_nodes; i++)
        if(ui->nodes[i].id == 0) return &ui->nodes[i];
    return NULL;
}

static oui_node_t **child_link(oui_ui_t *ui, oui_node_t *parent)
{
    return parent ? &parent->first : &ui->roots;
}

/* Insert n into parent's logical children at index (clamped to the end). */
static uint32_t link_child(oui_ui_t *ui, oui_node_t *parent, oui_node_t *n, uint32_t index)
{
    oui_node_t **pp = child_link(ui, parent);
    uint32_t i = 0;
    while(*pp && i < index) {
        pp = &(*pp)->next;
        i++;
    }
    n->next = *pp;
    *pp = n;
    n->parent = parent;
    return i;
}

static void unlink_child(oui_ui_t *ui, oui_node_t *n)
{
    oui_node_t **pp = child_link(ui, n->parent);
    while(*pp && *pp != n) pp = &(*pp)->next;
    if(*pp) *pp = n->next;
    n->next = NULL;
    n->parent = NULL;
}

static lv_obj_t *content_of(oui_ui_t *ui, oui_node_t *parent)
{
    return parent ? parent->content : ui->cfg.parent;
}

static bool is_container(const oui_node_t *n)
{
    return n && (oui_kinds[n->kind].flags & OUI_KIND_CONTAINER);
}

static uint8_t subtree_height(const oui_node_t *n)
{
    uint8_t h = 0;
    for(const oui_node_t *k = n->first; k; k = k->next) {
        uint8_t kh = subtree_height(k);
        if(kh > h) h = kh;
    }
    return (uint8_t)(h + 1);
}

static void set_depths(oui_node_t *n, uint8_t depth)
{
    n->depth = depth;
    for(oui_node_t *k = n->first; k; k = k->next) set_depths(k, (uint8_t)(depth + 1));
}

static void pending_remove(oui_ui_t *ui, oui_node_t *n)
{
    if(!(n->flags & OUI_N_PENDING)) return;
    oui_node_t **pp = &ui->pending_head;
    oui_node_t *prev = NULL;
    while(*pp && *pp != n) {
        prev = *pp;
        pp = &(*pp)->next_pending;
    }
    if(*pp) *pp = n->next_pending;
    if(ui->pending_tail == n) ui->pending_tail = prev;
    n->next_pending = NULL;
    n->flags &= (uint8_t)~OUI_N_PENDING;
}

/* Detach the on-screen keyboard from any text area in n's subtree. */
static void release_keyboard(oui_ui_t *ui, oui_node_t *n)
{
    if(!ui->cfg.keyboard) return;
    for(oui_node_t *k = n->first; k; k = k->next) release_keyboard(ui, k);
    if(n->focus && lv_keyboard_get_textarea(ui->cfg.keyboard) == n->focus) {
        lv_keyboard_set_textarea(ui->cfg.keyboard, NULL);
        lv_obj_add_flag(ui->cfg.keyboard, LV_OBJ_FLAG_HIDDEN);
    }
}

/* Release the slots of n's subtree, after its LVGL objects are gone. */
static void free_slots(oui_ui_t *ui, oui_node_t *n)
{
    oui_node_t *k = n->first;
    while(k) {
        oui_node_t *next = k->next;
        free_slots(ui, k);
        k = next;
    }
    pending_remove(ui, n);
    if(oui_kinds[n->kind].release) oui_kinds[n->kind].release(n);
    memset(n, 0, sizeof(*n));
    ui->stats.nodes--;
}

static void delete_node(oui_ui_t *ui, oui_node_t *n)
{
    lv_obj_t *obj = n->obj;
    unlink_child(ui, n);
    release_keyboard(ui, n);
    /* Delete the widgets while their nodes are still valid: LVGL moves group
     * focus during deletion and sends focus events to widgets of this subtree. */
    bool quiet = ui->quiet;
    ui->quiet = true;
    if(obj) lv_obj_delete(obj);
    ui->quiet = quiet;
    free_slots(ui, n);
    ui->focus_dirty = true;
}

/* Place n's outer object at its logical index inside the parent's content. */
static void place(oui_ui_t *ui, oui_node_t *n, uint32_t index)
{
    lv_obj_t *content = content_of(ui, n->parent);
    if(lv_obj_get_parent(n->obj) != content) lv_obj_set_parent(n->obj, content);
    lv_obj_move_to_index(n->obj, (int32_t)index);
    oui_layout_child(n);
}

/* ------------------------------------------------------------------ */
/* Focus order: OpenUI widgets first, in tree order                    */
/* ------------------------------------------------------------------ */

static void collect_focus(oui_ui_t *ui, oui_node_t *n, int *count)
{
    for(; n; n = n->next) {
        const oui_kind_t *k = &oui_kinds[n->kind];
        if(k->focusables && *count < ui->focus_cap)
            *count += k->focusables(n, ui->focus_buf + *count, ui->focus_cap - *count);
        collect_focus(ui, n->first, count);
    }
}

static void *group_node_of(lv_group_t *g, lv_obj_t *obj)
{
    lv_obj_t **i;
    LV_LL_READ(&g->obj_ll, i) {
        if(*i == obj) return i;
    }
    return NULL;
}

static void sync_focus_order(oui_ui_t *ui)
{
    lv_group_t *g = ui->cfg.group;
    if(!g || !ui->focus_dirty) return;
    ui->focus_dirty = false;
    int count = 0;
    collect_focus(ui, ui->roots, &count);
    void *anchor = lv_ll_get_head(&g->obj_ll);
    for(int i = 0; i < count; i++) {
        void *node = group_node_of(g, ui->focus_buf[i]);
        if(!node) continue;
        /* Moving a list node keeps its address, so g->obj_focus stays valid. */
        if(node == anchor) anchor = lv_ll_get_next(&g->obj_ll, anchor);
        else lv_ll_move_before(&g->obj_ll, node, anchor);
    }
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

static void fill_event(oui_node_t *n, oui_event_t *ev, oui_event_kind_t kind)
{
    memset(ev, 0, sizeof(*ev));
    ev->kind = kind;
    ev->node = n->id;
    ev->key = n->key;
    ev->widget = oui_kinds[n->kind].name;
    ev->decimals = n->dec;
    ev->text = "";
}

static void deliver(oui_ui_t *ui, oui_node_t *n, oui_event_t *ev)
{
    ev->seq = ++ui->seq;
    n->local_seq = ev->seq;
    ui->stats.events++;
    bool was_busy = ui->busy;
    ui->busy = true; /* callbacks must not feed the renderer */
    if(ui->cfg.on_event) ui->cfg.on_event(ui, ev, ui->cfg.user);
    outbuf_t o = {ui->out, 0, ui->out_cap};
    ob_str(&o, "EV ");
    ob_uint(&o, ev->seq);
    ob_str(&o, " ");
    ob_uint(&o, n->id);
    if(ev->kind == OUI_EVENT_CLICK) ob_str(&o, " click");
    else {
        ob_str(&o, " change ");
        if(ev->is_text) ob_quoted(&o, ev->text ? ev->text : "");
        else ob_int(&o, ev->value);
    }
    send_line(ui, o.p, o.len);
    ui->busy = was_busy;
}

static void flush_pending(oui_ui_t *ui)
{
    while(ui->pending_head) {
        oui_node_t *n = ui->pending_head;
        ui->pending_head = n->next_pending;
        if(!ui->pending_head) ui->pending_tail = NULL;
        n->next_pending = NULL;
        n->flags &= (uint8_t)~OUI_N_PENDING;
        oui_event_t ev;
        fill_event(n, &ev, OUI_EVENT_CHANGE);
        if(oui_kinds[n->kind].read) oui_kinds[n->kind].read(n, &ev);
        deliver(ui, n, &ev);
    }
}

void oui_mark_change(oui_node_t *n)
{
    oui_ui_t *ui = n->ui;
    if(ui->quiet || (n->flags & OUI_N_PENDING)) return;
    n->flags |= OUI_N_PENDING;
    n->next_pending = NULL;
    if(ui->pending_tail) ui->pending_tail->next_pending = n;
    else ui->pending_head = n;
    ui->pending_tail = n;
}

void oui_emit_click(oui_node_t *n)
{
    oui_ui_t *ui = n->ui;
    if(ui->quiet) return;
    flush_pending(ui); /* a click must follow the edits made before it */
    oui_event_t ev;
    fill_event(n, &ev, OUI_EVENT_CLICK);
    deliver(ui, n, &ev);
}

static void mark_all_values(oui_ui_t *ui, oui_node_t *n)
{
    for(; n; n = n->next) {
        if(oui_kinds[n->kind].flags & OUI_KIND_VALUE) oui_mark_change(n);
        mark_all_values(ui, n->first);
    }
}

void oui_poll(oui_ui_t *ui)
{
    if(!ui || ui->busy) return;
    flush_pending(ui);
    sync_focus_order(ui);
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

static void add_focusables(oui_ui_t *ui, oui_node_t *n)
{
    const oui_kind_t *k = &oui_kinds[n->kind];
    if(!k->focusables) return;
    lv_obj_t *objs[32];
    int c = k->focusables(n, objs, 32);
    for(int i = 0; i < c; i++) {
        lv_obj_add_flag(objs[i], LV_OBJ_FLAG_SCROLL_ON_FOCUS);
        if(ui->cfg.group) lv_group_add_obj(ui->cfg.group, objs[i]);
    }
    if(n->focus) oui_focus_ring(n->focus);
    ui->focus_dirty = true;
}

static int op_new(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id, pid;
    int32_t index;
    if(nt != 5 || !tok_u16(&t[1], 1, &id) || !tok_u16(&t[2], 0, &pid) || !oui_tok_int(&t[3], &index) || index < 0)
        return OUI_E_SYNTAX;
    if(node_by_id(ui, id)) return OUI_E_EXISTS;
    oui_node_t *parent = NULL;
    if(pid) {
        parent = node_by_id(ui, pid);
        if(!is_container(parent)) return OUI_E_PARENT;
    }
    uint8_t depth = (uint8_t)(parent ? parent->depth + 1 : 1);
    if(depth > ui->cfg.max_depth) return OUI_E_DEPTH;
    int kind = oui_kind_find(t[4].s);
    if(kind < 0 || t[4].quoted) return OUI_E_KIND;
    oui_node_t *n = node_alloc(ui);
    if(!n) return OUI_E_NODES;

    memset(n, 0, sizeof(*n));
    n->ui = ui;
    n->id = (uint16_t)id;
    n->kind = (uint8_t)kind;
    n->depth = depth;
    ui->quiet = true;
    oui_kinds[kind].create(n, content_of(ui, parent));
    ui->quiet = false;
    if(!n->obj) {
        memset(n, 0, sizeof(*n));
        return OUI_E_MEMORY;
    }
    if(!n->content) n->content = n->obj;
    ui->stats.nodes++;
    if(ui->stats.nodes > ui->stats.peak_nodes) ui->stats.peak_nodes = ui->stats.nodes;
    uint32_t at = link_child(ui, parent, n, (uint32_t)index);
    place(ui, n, at);
    add_focusables(ui, n);
    return OUI_OK;
}

static int op_move(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id, pid;
    int32_t index;
    if(nt != 4 || !tok_u16(&t[1], 1, &id) || !tok_u16(&t[2], 0, &pid) || !oui_tok_int(&t[3], &index) || index < 0)
        return OUI_E_SYNTAX;
    oui_node_t *n = node_by_id(ui, id);
    if(!n) return OUI_E_ID;
    oui_node_t *parent = NULL;
    if(pid) {
        parent = node_by_id(ui, pid);
        if(!is_container(parent)) return OUI_E_PARENT;
        for(oui_node_t *a = parent; a; a = a->parent)
            if(a == n) return OUI_E_CYCLE;
    }
    uint8_t depth = (uint8_t)(parent ? parent->depth + 1 : 1);
    if(depth + subtree_height(n) - 1 > ui->cfg.max_depth) return OUI_E_DEPTH;
    unlink_child(ui, n);
    uint32_t at = link_child(ui, parent, n, (uint32_t)index);
    set_depths(n, depth);
    place(ui, n, at);
    ui->focus_dirty = true;
    return OUI_OK;
}

static int op_del(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id;
    if(nt != 2 || !tok_u16(&t[1], 1, &id)) return OUI_E_SYNTAX;
    oui_node_t *n = node_by_id(ui, id);
    if(!n) return OUI_E_ID;
    delete_node(ui, n);
    return OUI_OK;
}

static void apply_disabled(oui_node_t *n, bool off)
{
    if(off) n->flags |= OUI_N_DISABLED;
    else n->flags &= (uint8_t)~OUI_N_DISABLED;
    lv_obj_t *objs[32];
    int c = oui_kinds[n->kind].focusables ? oui_kinds[n->kind].focusables(n, objs, 32) : 0;
    if(c == 0 && n->focus) objs[c++] = n->focus;
    for(int i = 0; i < c; i++) {
        if(off) lv_obj_add_state(objs[i], LV_STATE_DISABLED);
        else lv_obj_remove_state(objs[i], LV_STATE_DISABLED);
    }
}

static int op_set(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id;
    /* A list property may be empty (SET id labels): kinds check their own value counts. */
    if(nt < 3 || !tok_u16(&t[1], 1, &id) || t[2].quoted) return OUI_E_SYNTAX;
    oui_node_t *n = node_by_id(ui, id);
    if(!n) return OUI_E_ID;
    const char *prop = t[2].s;
    oui_tok_t *v = &t[3];
    int nv = nt - 3;
    bool b;
    int32_t i;
    if(strcmp(prop, "key") == 0) {
        if(nv != 1 || !v->quoted || v->len >= OUI_KEY_MAX) return OUI_E_VALUE;
        memcpy(n->key, v->s, (size_t)v->len + 1);
        return OUI_OK;
    }
    if(strcmp(prop, "hidden") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        if(b) lv_obj_add_flag(n->obj, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_remove_flag(n->obj, LV_OBJ_FLAG_HIDDEN);
        return OUI_OK;
    }
    if(strcmp(prop, "disabled") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        apply_disabled(n, b);
        return OUI_OK;
    }
    if(strcmp(prop, "grow") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > 16) return OUI_E_VALUE;
        n->grow = (uint8_t)i;
        oui_layout_child(n);
        return OUI_OK;
    }
    ui->quiet = true;
    int rc = oui_kinds[n->kind].set(n, prop, v, nv);
    ui->quiet = false;
    return rc;
}

static int op_val(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id;
    int32_t ack;
    if(nt != 4 || !tok_u16(&t[1], 1, &id) || !oui_tok_int(&t[3], &ack) || ack < 0) return OUI_E_SYNTAX;
    oui_node_t *n = node_by_id(ui, id);
    if(!n) return OUI_E_ID;
    const oui_kind_t *k = &oui_kinds[n->kind];
    if(!(k->flags & OUI_KIND_VALUE) || !k->value) return OUI_E_PROP;
    if((k->flags & OUI_KIND_TEXT) ? !t[2].quoted : t[2].quoted) return OUI_E_VALUE;
    /* The gateway computed this value before seeing the user's latest edit to
     * this widget: keep the edit. Its change event is on the way. */
    if((n->flags & OUI_N_PENDING) || (uint32_t)ack < n->local_seq) {
        ui->stats.stale_values++;
        return OUI_OK;
    }
    ui->quiet = true;
    int rc = k->value(n, &t[2]);
    ui->quiet = false;
    if(rc == OUI_OK && ui->cfg.on_event) {
        /* Let the firmware mirror values the program sets, as it mirrors user edits. */
        oui_event_t ev;
        fill_event(n, &ev, OUI_EVENT_CHANGE);
        ev.remote = true;
        if(k->read) k->read(n, &ev);
        ui->cfg.on_event(ui, &ev, ui->cfg.user);
    }
    return rc;
}

static int op_focus(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    uint32_t id;
    if(nt != 2 || !tok_u16(&t[1], 1, &id)) return OUI_E_SYNTAX;
    oui_node_t *n = node_by_id(ui, id);
    if(!n) return OUI_E_ID;
    if(!n->focus) return OUI_E_PROP;
    sync_focus_order(ui);
    if(ui->cfg.group) lv_group_focus_obj(n->focus);
    lv_obj_scroll_to_view_recursive(n->obj, LV_ANIM_ON);
    return OUI_OK;
}

static void send_ready(oui_ui_t *ui)
{
    outbuf_t o = {ui->out, 0, ui->out_cap};
    lv_obj_update_layout(ui->cfg.parent);
    ob_str(&o, "READY ");
    ob_uint(&o, OUI_PROTOCOL_VERSION);
    ob_str(&o, " nodes=");
    ob_uint(&o, ui->cfg.max_nodes);
    ob_str(&o, " depth=");
    ob_uint(&o, ui->cfg.max_depth);
    ob_str(&o, " text=");
    ob_uint(&o, ui->cfg.max_text);
    ob_str(&o, " line=");
    ob_uint(&o, ui->cfg.max_line);
    ob_str(&o, " opts=");
    ob_uint(&o, ui->cfg.max_options);
    ob_str(&o, " w=");
    ob_int(&o, lv_obj_get_content_width(ui->cfg.parent));
    ob_str(&o, " h=");
    ob_int(&o, lv_obj_get_content_height(ui->cfg.parent));
    ob_str(&o, " seq=");
    ob_uint(&o, ui->seq);
    static const char *const charsets[] = {"ascii", "latin1", "utf8"};
    ob_str(&o, " charset=");
    ob_str(&o, charsets[ui->cfg.charset]);
    ob_str(&o, " kinds=");
    for(int k = 0; k < oui_kind_count; k++) {
        if(k) ob_str(&o, ",");
        ob_str(&o, oui_kinds[k].name);
    }
    send_line(ui, o.p, o.len);
}

static void reply_num(oui_ui_t *ui, const char *word, const oui_tok_t *arg)
{
    outbuf_t o = {ui->out, 0, ui->out_cap};
    ob_str(&o, word);
    ob_str(&o, " ");
    ob_str(&o, arg->s);
    send_line(ui, o.p, o.len);
}

void oui_reset(oui_ui_t *ui)
{
    while(ui->roots) delete_node(ui, ui->roots);
    ui->pending_head = ui->pending_tail = NULL;
}

static int dispatch(oui_ui_t *ui, oui_tok_t *t, int nt)
{
    const char *op = t[0].s;
    int32_t num;
    if(t[0].quoted) return OUI_E_SYNTAX;
    if(strcmp(op, "NEW") == 0) return op_new(ui, t, nt);
    if(strcmp(op, "SET") == 0) return op_set(ui, t, nt);
    if(strcmp(op, "VAL") == 0) return op_val(ui, t, nt);
    if(strcmp(op, "MOVE") == 0) return op_move(ui, t, nt);
    if(strcmp(op, "DEL") == 0) return op_del(ui, t, nt);
    if(strcmp(op, "FOCUS") == 0) return op_focus(ui, t, nt);
    if(strcmp(op, "BEGIN") == 0) return nt == 2 && oui_tok_int(&t[1], &num) ? OUI_OK : OUI_E_SYNTAX;
    if(strcmp(op, "END") == 0) {
        if(nt != 2 || !oui_tok_int(&t[1], &num)) return OUI_E_SYNTAX;
        sync_focus_order(ui);
        ui->stats.batches++;
        reply_num(ui, "ACK", &t[1]);
        return OUI_OK;
    }
    if(strcmp(op, "SYNC") == 0) {
        /* After a link outage: report every input's current value, so edits made
         * while the gateway was away reach it (in tree order). */
        if(nt != 1) return OUI_E_SYNTAX;
        mark_all_values(ui, ui->roots);
        flush_pending(ui);
        return OUI_OK;
    }
    if(strcmp(op, "RESET") == 0) {
        if(nt != 1) return OUI_E_SYNTAX;
        oui_reset(ui);
        return OUI_OK;
    }
    if(strcmp(op, "STREAM") == 0) {
        if(nt != 2 || t[1].quoted || t[1].len >= sizeof(ui->stream)) return OUI_E_SYNTAX;
        if(strcmp(ui->stream, t[1].s) != 0) {
            memcpy(ui->stream, t[1].s, (size_t)t[1].len + 1);
            oui_event_t ev;
            memset(&ev, 0, sizeof(ev));
            ev.kind = OUI_EVENT_STATUS;
            ev.key = "";
            ev.widget = "";
            ev.is_text = true;
            ev.text = ui->stream;
            if(ui->cfg.on_event) ui->cfg.on_event(ui, &ev, ui->cfg.user);
        }
        return OUI_OK;
    }
    if(strcmp(op, "HELLO") == 0) {
        if(nt != 2 || !oui_tok_int(&t[1], &num)) return OUI_E_SYNTAX;
        send_ready(ui);
        return OUI_OK;
    }
    if(strcmp(op, "PING") == 0) {
        if(nt != 2 || !oui_tok_int(&t[1], &num)) return OUI_E_SYNTAX;
        reply_num(ui, "PONG", &t[1]);
        return OUI_OK;
    }
    return OUI_E_OP;
}

/* Handle one line held in a writable buffer of at least len + 1 bytes. */
static int process_line(oui_ui_t *ui, char *s, size_t len)
{
    if(len && s[len - 1] == '\r') len--;
    s[len] = '\0';
    ui->stats.lines++;
    size_t skip = 0;
    while(skip < len && s[skip] == ' ') skip++;
    if(skip == len || s[skip] == '#') return OUI_OK; /* blank line or comment */

    /* Keep the op name and id for the ERR line before tokens are rewritten. */
    char op[8] = "?";
    uint32_t id = 0;
    size_t i = 0;
    while(skip + i < len && s[skip + i] != ' ' && i < sizeof(op) - 1) {
        op[i] = s[skip + i];
        i++;
    }
    op[i] = '\0';
    const char *num = s + skip + i;
    while(*num == ' ') num++;
    for(; *num >= '0' && *num <= '9' && id < 100000; num++) id = id * 10 + (uint32_t)(*num - '0');

    int nt = 0;
    int rc = tokenize(ui, s, len, &nt);
    if(rc == OUI_OK && nt == 0) return OUI_OK;
    bool was_busy = ui->busy;
    ui->busy = true;
    if(rc == OUI_OK) rc = dispatch(ui, ui->toks, nt);
    ui->busy = was_busy;
    if(rc == OUI_OK) ui->stats.ops++;
    else {
        ui->stats.rejected++;
        send_err(ui, rc, op, id);
    }
    return rc;
}

int oui_handle_line(oui_ui_t *ui, const char *line, size_t len)
{
    if(!ui || !line) return OUI_E_SYNTAX;
    if(ui->busy) {
        ui->stats.reentrant++;
        return OUI_E_BUSY;
    }
    if(len > ui->cfg.max_line) {
        ui->stats.overlong++;
        send_err(ui, OUI_E_LINE, "?", 0);
        return OUI_E_LINE;
    }
    memcpy(ui->work, line, len);
    return process_line(ui, ui->work, len);
}

size_t oui_feed(oui_ui_t *ui, const void *data, size_t len)
{
    if(!ui || !data) return 0;
    if(ui->busy) {
        ui->stats.reentrant++;
        return 0;
    }
    const char *p = data;
    ui->stats.bytes += (uint32_t)len;
    for(size_t i = 0; i < len; i++) {
        char c = p[i];
        if(c == '\n') {
            if(ui->line_overflow) {
                ui->line_overflow = false;
                ui->stats.overlong++;
                send_err(ui, OUI_E_LINE, "?", 0);
            }
            else process_line(ui, ui->line, ui->line_len);
            ui->line_len = 0;
        }
        else if(ui->line_overflow) continue;
        else if(ui->line_len < ui->cfg.max_line) ui->line[ui->line_len++] = c;
        else ui->line_overflow = true;
    }
    return len;
}

/* ------------------------------------------------------------------ */
/* Lifecycle and queries                                               */
/* ------------------------------------------------------------------ */

oui_ui_t *oui_create(const oui_config_t *cfg)
{
    if(!cfg || !cfg->parent || cfg->max_nodes == 0 || cfg->max_depth == 0 || cfg->max_text < 16 ||
       cfg->max_line < 64 || cfg->max_options == 0 || cfg->max_options > 64 || cfg->charset > OUI_CHARSET_UTF8)
        return NULL;
    oui_ui_t *ui = lv_malloc_zeroed(sizeof(*ui));
    if(!ui) return NULL;
    ui->cfg = *cfg;
    ui->max_toks = 8 + 2 * cfg->max_options;
    ui->out_cap = 64 + 4 * (size_t)cfg->max_text;
    if(ui->out_cap < (size_t)cfg->max_line) ui->out_cap = cfg->max_line;
    ui->focus_cap = cfg->max_nodes + cfg->max_options;
    ui->nodes = lv_malloc_zeroed(sizeof(oui_node_t) * cfg->max_nodes);
    ui->toks = lv_malloc_zeroed(sizeof(oui_tok_t) * (size_t)ui->max_toks);
    ui->line = lv_malloc((size_t)cfg->max_line + 1);
    ui->work = lv_malloc((size_t)cfg->max_line + 1);
    ui->out = lv_malloc(ui->out_cap);
    ui->focus_buf = lv_malloc(sizeof(lv_obj_t *) * (size_t)ui->focus_cap);
    if(!ui->nodes || !ui->toks || !ui->line || !ui->work || !ui->out || !ui->focus_buf) {
        oui_destroy(ui);
        return NULL;
    }
    memcpy(ui->stream, "idle", 5);
    return ui;
}

void oui_destroy(oui_ui_t *ui)
{
    if(!ui) return;
    if(ui->nodes) oui_reset(ui);
    lv_free(ui->nodes);
    lv_free(ui->toks);
    lv_free(ui->line);
    lv_free(ui->work);
    lv_free(ui->out);
    lv_free(ui->focus_buf);
    lv_free(ui);
}

static oui_node_t *find_key(oui_node_t *n, const char *key)
{
    for(; n; n = n->next) {
        if(strcmp(n->key, key) == 0) return n;
        oui_node_t *f = find_key(n->first, key);
        if(f) return f;
    }
    return NULL;
}

lv_obj_t *oui_find(oui_ui_t *ui, const char *key)
{
    if(!ui || !key || !*key) return NULL;
    oui_node_t *n = find_key(ui->roots, key);
    return n ? (n->focus ? n->focus : n->obj) : NULL;
}

lv_obj_t *oui_find_id(oui_ui_t *ui, uint16_t id)
{
    oui_node_t *n = ui ? node_by_id(ui, id) : NULL;
    return n ? (n->focus ? n->focus : n->obj) : NULL;
}

static oui_node_t *find_focus(oui_node_t *n, lv_obj_t *focused)
{
    for(; n; n = n->next) {
        if(n->focus == focused) return n;
        lv_obj_t *objs[32];
        int c = oui_kinds[n->kind].focusables ? oui_kinds[n->kind].focusables(n, objs, 32) : 0;
        for(int i = 0; i < c; i++)
            if(objs[i] == focused) return n;
        oui_node_t *f = find_focus(n->first, focused);
        if(f) return f;
    }
    return NULL;
}

const char *oui_focused_key(oui_ui_t *ui)
{
    if(!ui || !ui->cfg.group) return NULL;
    lv_obj_t *f = lv_group_get_focused(ui->cfg.group);
    if(!f) return NULL;
    oui_node_t *n = find_focus(ui->roots, f);
    return n ? n->key : NULL;
}

/* ------------------------------------------------------------------ */
/* Dump                                                                */
/* ------------------------------------------------------------------ */

static void w_put(oui_writer_t *w, const char *s, size_t n)
{
    if(w->len < w->cap) {
        size_t room = w->cap - w->len;
        memcpy(w->buf + w->len, s, n < room ? n : room);
    }
    w->len += n;
}

void oui_w_raw(oui_writer_t *w, const char *s) { w_put(w, s, strlen(s)); }

void oui_w_str(oui_writer_t *w, const char *s)
{
    static const char hex[] = "0123456789abcdef";
    w_put(w, "\"", 1);
    for(; s && *s; s++) {
        unsigned char c = (unsigned char)*s;
        if(c == '"' || c == '\\') {
            char e[2] = {'\\', (char)c};
            w_put(w, e, 2);
        }
        else if(c < 0x20) {
            char e[6] = {'\\', 'u', '0', '0', hex[c >> 4], hex[c & 15]};
            w_put(w, e, 6);
        }
        else w_put(w, (const char *)&c, 1);
    }
    w_put(w, "\"", 1);
}

void oui_w_int(oui_writer_t *w, int32_t v)
{
    char tmp[16];
    outbuf_t o = {tmp, 0, sizeof(tmp)};
    ob_int(&o, v);
    w_put(w, tmp, o.len);
}

void oui_w_key(oui_writer_t *w, const char *k)
{
    w_put(w, ",", 1);
    oui_w_str(w, k);
    w_put(w, ":", 1);
}

static void dump_nodes(oui_ui_t *ui, oui_node_t *n, oui_writer_t *w)
{
    lv_obj_t *focused = ui->cfg.group ? lv_group_get_focused(ui->cfg.group) : NULL;
    w_put(w, "[", 1);
    for(bool first = true; n; n = n->next, first = false) {
        if(!first) w_put(w, ",", 1);
        oui_w_raw(w, "{\"kind\":");
        oui_w_str(w, oui_kinds[n->kind].name);
        if(n->key[0]) {
            oui_w_key(w, "key");
            oui_w_str(w, n->key);
        }
        if(oui_kinds[n->kind].dump) oui_kinds[n->kind].dump(n, w);
        if(lv_obj_has_flag(n->obj, LV_OBJ_FLAG_HIDDEN)) oui_w_raw(w, ",\"hidden\":true");
        if(n->flags & OUI_N_DISABLED) oui_w_raw(w, ",\"disabled\":true");
        if(focused && find_focus(n, focused) == n) oui_w_raw(w, ",\"focused\":true");
        if(n->first) {
            oui_w_key(w, "children");
            dump_nodes(ui, n->first, w);
        }
        w_put(w, "}", 1);
    }
    w_put(w, "]", 1);
}

size_t oui_dump(oui_ui_t *ui, char *buf, size_t cap)
{
    oui_writer_t w = {buf, cap, 0};
    dump_nodes(ui, ui->roots, &w);
    if(cap) buf[w.len < cap ? w.len : cap - 1] = '\0';
    return w.len;
}
