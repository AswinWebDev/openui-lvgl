/**
 * OpenUI for LVGL: the native widget set.
 *
 * Each kind creates real LVGL widgets, accepts a fixed set of properties, and
 * (for inputs) reports user edits to the core, which coalesces them into
 * change events. Display styling comes from the active LVGL theme; the kinds
 * only add layout and a few semantic colors.
 */
#include "oui_internal.h"

#include <string.h>

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

static void plain(lv_obj_t *o)
{
    lv_obj_set_style_bg_opa(o, LV_OPA_TRANSP, 0);
    lv_obj_set_style_border_width(o, 0, 0);
    lv_obj_set_style_pad_all(o, 0, 0);
    lv_obj_set_style_radius(o, 0, 0);
    lv_obj_set_style_shadow_width(o, 0, 0);
    lv_obj_remove_flag(o, LV_OBJ_FLAG_SCROLLABLE);
    lv_obj_remove_flag(o, LV_OBJ_FLAG_CLICKABLE);
}

/* Layout boxes may draw 6 px outside themselves: room for a child's 5 px focus ring. */
static void ring_room_cb(lv_event_t *e)
{
    int32_t *size = lv_event_get_param(e);
    if(*size < 6) *size = 6;
}

static lv_obj_t *flex_box(lv_obj_t *parent, lv_flex_flow_t flow, int32_t gap)
{
    lv_obj_t *o = lv_obj_create(parent);
    if(!o) return NULL;
    plain(o);
    lv_obj_add_flag(o, LV_OBJ_FLAG_OVERFLOW_VISIBLE); /* focus rings of children are not clipped */
    lv_obj_add_event_cb(o, ring_room_cb, LV_EVENT_REFR_EXT_DRAW_SIZE, NULL);
    lv_obj_refresh_ext_draw_size(o);
    lv_obj_set_layout(o, LV_LAYOUT_FLEX);
    lv_obj_set_flex_flow(o, flow);
    lv_obj_set_style_pad_row(o, gap, 0);
    lv_obj_set_style_pad_column(o, gap, 0);
    lv_obj_set_size(o, LV_PCT(100), LV_SIZE_CONTENT);
    return o;
}

static lv_obj_t *new_label(lv_obj_t *parent, const lv_font_t *font)
{
    lv_obj_t *l = lv_label_create(parent);
    lv_label_set_text(l, "");
    if(font) lv_obj_set_style_text_font(l, font, 0);
    return l;
}

static lv_color_t muted_color(void) { return lv_palette_main(LV_PALETTE_GREY); }

static bool color_by_name(const char *name, lv_color_t *out)
{
    static const struct {
        const char *name;
        lv_palette_t p;
    } map[] = {
        {"red", LV_PALETTE_RED},       {"pink", LV_PALETTE_PINK},     {"purple", LV_PALETTE_PURPLE},
        {"indigo", LV_PALETTE_INDIGO}, {"blue", LV_PALETTE_BLUE},     {"cyan", LV_PALETTE_CYAN},
        {"teal", LV_PALETTE_TEAL},     {"green", LV_PALETTE_GREEN},   {"lime", LV_PALETTE_LIME},
        {"yellow", LV_PALETTE_YELLOW}, {"amber", LV_PALETTE_AMBER},   {"orange", LV_PALETTE_ORANGE},
        {"brown", LV_PALETTE_BROWN},   {"grey", LV_PALETTE_GREY},     {"gray", LV_PALETTE_GREY},
    };
    for(size_t i = 0; i < sizeof(map) / sizeof(map[0]); i++) {
        if(strcmp(name, map[i].name) == 0) {
            *out = lv_palette_main(map[i].p);
            return true;
        }
    }
    if(name[0] == '#' && strlen(name) == 7) {
        uint32_t v = 0;
        for(int i = 1; i < 7; i++) {
            char c = name[i];
            int d = (c >= '0' && c <= '9') ? c - '0' : (c >= 'a' && c <= 'f') ? c - 'a' + 10
                                                     : (c >= 'A' && c <= 'F') ? c - 'A' + 10 : -1;
            if(d < 0) return false;
            v = v * 16 + (uint32_t)d;
        }
        *out = lv_color_hex(v);
        return true;
    }
    return false;
}

/* Index of `word` in a NULL-terminated list, or -1. */
static int word_index(const oui_tok_t *t, const char *const *words)
{
    if(t->quoted) return -1;
    for(int i = 0; words[i]; i++)
        if(strcmp(t->s, words[i]) == 0) return i;
    return -1;
}

static int set_label_text(lv_obj_t *l, const oui_tok_t *v, int nv, bool hide_empty)
{
    if(nv != 1 || !v->quoted || !l) return OUI_E_VALUE;
    lv_label_set_text(l, v->s);
    if(hide_empty) {
        if(v->len) lv_obj_remove_flag(l, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_add_flag(l, LV_OBJ_FLAG_HIDDEN);
    }
    return OUI_OK;
}

static const char *label_text(lv_obj_t *l) { return l ? lv_label_get_text(l) : ""; }

/* "1234" with dec 2 -> "12.34"; unit appended. */
static void format_scaled(char *buf, size_t cap, int32_t v, uint8_t dec, const char *unit)
{
    char tmp[32];
    int64_t a = v < 0 ? -(int64_t)v : v;
    int64_t pow = 1;
    for(uint8_t i = 0; i < dec; i++) pow *= 10;
    int64_t ip = a / pow, fp = a % pow;
    size_t n = 0;
    if(v < 0) tmp[n++] = '-';
    char digits[24];
    int d = 0;
    do {
        digits[d++] = (char)('0' + ip % 10);
        ip /= 10;
    } while(ip);
    while(d) tmp[n++] = digits[--d];
    if(dec) {
        tmp[n++] = '.';
        for(int i = dec - 1; i >= 0; i--) {
            int64_t p = 1;
            for(int k = 0; k < i; k++) p *= 10;
            tmp[n++] = (char)('0' + (fp / p) % 10);
        }
    }
    tmp[n] = '\0';
    lv_snprintf(buf, cap, "%s%s", tmp, unit ? unit : "");
}

#define TEXT_VARIANT_TAG 10

void oui_layout_child(oui_node_t *n)
{
    bool row = n->parent && (n->parent->flags & OUI_N_ROW);
    bool fill = (oui_kinds[n->kind].flags & OUI_KIND_FILL) != 0;
    if(n->obj && lv_obj_check_type(n->obj, &lv_label_class) && n->variant == TEXT_VARIANT_TAG) fill = false; /* a tag hugs its text */
    if(oui_kinds[n->kind].flags & OUI_KIND_FIXED) {
        lv_obj_set_flex_grow(n->obj, 0);
        return;
    }
    if(row) {
        lv_obj_set_flex_grow(n->obj, n->grow);
        lv_obj_set_width(n->obj, n->grow ? 1 : LV_SIZE_CONTENT);
    }
    else {
        lv_obj_set_flex_grow(n->obj, 0);
        lv_obj_set_width(n->obj, fill ? LV_PCT(100) : LV_SIZE_CONTENT);
    }
}

void oui_focus_ring(lv_obj_t *obj)
{
    lv_obj_set_style_outline_width(obj, 2, LV_STATE_FOCUSED);
    lv_obj_set_style_outline_pad(obj, 3, LV_STATE_FOCUSED);
    lv_obj_set_style_outline_color(obj, lv_palette_main(LV_PALETTE_AMBER), LV_STATE_FOCUSED);
}

static void add_to_group(oui_node_t *n, lv_obj_t *obj)
{
    oui_focus_ring(obj);
    lv_group_t *g = oui_cfg(n->ui)->group;
    lv_obj_add_flag(obj, LV_OBJ_FLAG_SCROLL_ON_FOCUS);
    if(g) lv_group_add_obj(g, obj);
    oui_focus_dirty(n->ui);
}

static int one_focus(oui_node_t *n, lv_obj_t **out, int cap)
{
    if(!n->focus || cap < 1) return 0;
    out[0] = n->focus;
    return 1;
}

static void w_bool(oui_writer_t *w, const char *k, bool v)
{
    oui_w_key(w, k);
    oui_w_raw(w, v ? "true" : "false");
}

static void w_text(oui_writer_t *w, const char *k, const char *v)
{
    oui_w_key(w, k);
    oui_w_str(w, v);
}

static void w_num(oui_writer_t *w, const char *k, int32_t v)
{
    oui_w_key(w, k);
    oui_w_int(w, v);
}

/* Numeric range shared by slider, knob and progress: SET id range min max step dec. */
static int parse_range(oui_node_t *n, oui_tok_t *v, int nv)
{
    int32_t mn, mx, st, dec;
    if(nv != 4 || !oui_tok_int(&v[0], &mn) || !oui_tok_int(&v[1], &mx) || !oui_tok_int(&v[2], &st) ||
       !oui_tok_int(&v[3], &dec))
        return OUI_E_VALUE;
    if(mx < mn || st <= 0 || dec < 0 || dec > 6) return OUI_E_VALUE;
    if(((int64_t)mx - mn) / st > 100000) return OUI_E_VALUE; /* bounded number of steps */
    n->min = mn;
    n->max = mx;
    n->step = st;
    n->dec = (uint8_t)dec;
    return OUI_OK;
}

static int32_t steps_of(const oui_node_t *n) { return (int32_t)(((int64_t)n->max - n->min) / n->step); }

static int32_t index_of(const oui_node_t *n, int32_t v)
{
    int64_t i = ((int64_t)v - n->min + n->step / 2) / n->step;
    if(v < n->min) i = 0;
    int32_t s = steps_of(n);
    return i < 0 ? 0 : i > s ? s : (int32_t)i;
}

static int set_unit(oui_node_t *n, const oui_tok_t *v, int nv)
{
    if(nv != 1 || !v->quoted || v->len >= OUI_UNIT_MAX) return OUI_E_VALUE;
    memcpy(n->unit, v->s, (size_t)v->len + 1);
    return OUI_OK;
}

/* ------------------------------------------------------------------ */
/* box: Stack, Card, Form, ... (the only container kind)               */
/* ------------------------------------------------------------------ */

static const char *const box_styles[] = {"plain", "card", "panel", "bar", NULL};
static const char *const box_align[] = {"start", "center", "end", "between", "around", "evenly", NULL};

static void box_apply_style(oui_node_t *n)
{
    lv_obj_t *o = n->obj;
    if(n->variant == 0) { /* plain */
        plain(o);
        return;
    }
    /* card/panel/bar: back to the theme's card look, then tighten it for small screens. */
    lv_obj_remove_local_style_prop(o, LV_STYLE_BG_OPA, 0);
    lv_obj_remove_local_style_prop(o, LV_STYLE_BORDER_WIDTH, 0);
    lv_obj_remove_local_style_prop(o, LV_STYLE_RADIUS, 0);
    lv_obj_remove_local_style_prop(o, LV_STYLE_SHADOW_WIDTH, 0);
    lv_obj_set_style_pad_all(o, n->variant == 3 ? 6 : 10, 0);
    if(n->variant == 2) lv_obj_set_style_border_width(o, 0, 0);
    if(n->variant == 3) lv_obj_set_style_radius(o, 6, 0);
}

static void box_create(oui_node_t *n, lv_obj_t *parent)
{
    n->obj = n->content = flex_box(parent, LV_FLEX_FLOW_COLUMN, 8);
}

static void box_flow(oui_node_t *n, bool wrap)
{
    bool row = (n->flags & OUI_N_ROW) != 0;
    lv_flex_flow_t f = row ? (wrap ? LV_FLEX_FLOW_ROW_WRAP : LV_FLEX_FLOW_ROW)
                           : (wrap ? LV_FLEX_FLOW_COLUMN_WRAP : LV_FLEX_FLOW_COLUMN);
    lv_obj_set_flex_flow(n->content, f);
    for(oui_node_t *k = n->first; k; k = k->next) oui_layout_child(k);
}

/* Split a box into a title label and a content object, keeping the children. */
static void box_ensure_titled(oui_node_t *n)
{
    if(n->flags & OUI_N_TITLED) return;
    lv_obj_t *o = n->obj;
    lv_obj_t *content = flex_box(o, lv_obj_get_style_flex_flow(o, 0), lv_obj_get_style_pad_row(o, 0));
    lv_obj_set_style_flex_main_place(content, lv_obj_get_style_flex_main_place(o, 0), 0);
    lv_obj_set_style_flex_cross_place(content, lv_obj_get_style_flex_cross_place(o, 0), 0);
    while(lv_obj_get_child_count(o) > 1) {
        lv_obj_t *c = lv_obj_get_child(o, 0);
        if(c == content) break;
        lv_obj_set_parent(c, content);
    }
    lv_obj_t *title = new_label(o, &lv_font_montserrat_16);
    lv_label_set_long_mode(title, LV_LABEL_LONG_WRAP);
    lv_obj_set_width(title, LV_PCT(100));
    lv_obj_move_to_index(title, 0);
    lv_obj_set_flex_flow(o, LV_FLEX_FLOW_COLUMN);
    lv_obj_set_style_flex_main_place(o, LV_FLEX_ALIGN_START, 0);
    n->label = title;
    n->content = content;
    n->flags |= OUI_N_TITLED;
}

static int box_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    int32_t i;
    bool b;
    if(strcmp(prop, "dir") == 0) {
        int d = nv == 1 ? word_index(v, (const char *const[]){"column", "row", NULL}) : -1;
        if(d < 0) return OUI_E_VALUE;
        if(d) n->flags |= OUI_N_ROW;
        else n->flags &= (uint8_t)~OUI_N_ROW;
        box_flow(n, false);
        return OUI_OK;
    }
    if(strcmp(prop, "wrap") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        box_flow(n, b);
        return OUI_OK;
    }
    if(strcmp(prop, "gap") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > 64) return OUI_E_VALUE;
        lv_obj_set_style_pad_row(n->content, i, 0);
        lv_obj_set_style_pad_column(n->content, i, 0);
        return OUI_OK;
    }
    if(strcmp(prop, "pad") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > 64) return OUI_E_VALUE;
        lv_obj_set_style_pad_all(n->obj, i, 0);
        return OUI_OK;
    }
    if(strcmp(prop, "align") == 0) {
        int a = nv == 1 ? word_index(v, box_align) : -1;
        static const lv_flex_align_t m[] = {LV_FLEX_ALIGN_START,         LV_FLEX_ALIGN_CENTER,
                                            LV_FLEX_ALIGN_END,           LV_FLEX_ALIGN_SPACE_BETWEEN,
                                            LV_FLEX_ALIGN_SPACE_AROUND,  LV_FLEX_ALIGN_SPACE_EVENLY};
        if(a < 0) return OUI_E_VALUE;
        lv_obj_set_style_flex_main_place(n->content, m[a], 0);
        return OUI_OK;
    }
    if(strcmp(prop, "cross") == 0) {
        int a = nv == 1 ? word_index(v, (const char *const[]){"start", "center", "end", NULL}) : -1;
        static const lv_flex_align_t m[] = {LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_END};
        if(a < 0) return OUI_E_VALUE;
        lv_obj_set_style_flex_cross_place(n->content, m[a], 0);
        lv_obj_set_style_flex_track_place(n->content, m[a], 0);
        return OUI_OK;
    }
    if(strcmp(prop, "style") == 0) {
        int s = nv == 1 ? word_index(v, box_styles) : -1;
        if(s < 0) return OUI_E_VALUE;
        n->variant = (uint8_t)s;
        box_apply_style(n);
        return OUI_OK;
    }
    if(strcmp(prop, "title") == 0) {
        if(nv != 1 || !v->quoted) return OUI_E_VALUE;
        if(v->len == 0 && !(n->flags & OUI_N_TITLED)) return OUI_OK;
        box_ensure_titled(n);
        return set_label_text(n->label, v, nv, true);
    }
    if(strcmp(prop, "scroll") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        if(b) lv_obj_add_flag(n->content, LV_OBJ_FLAG_SCROLLABLE);
        else lv_obj_remove_flag(n->content, LV_OBJ_FLAG_SCROLLABLE);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void box_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "dir", (n->flags & OUI_N_ROW) ? "row" : "column");
    w_text(w, "style", box_styles[n->variant]);
    if(n->flags & OUI_N_TITLED) w_text(w, "title", label_text(n->label));
}

/* ------------------------------------------------------------------ */
/* text                                                                */
/* ------------------------------------------------------------------ */

static const char *const text_variants[] = {"body",  "title",   "heading", "caption", "muted", "mono",
                                            "metric", "error", "success", "warning", "tag",   NULL};

static void text_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *l = new_label(parent, NULL);
    lv_label_set_long_mode(l, LV_LABEL_LONG_WRAP);
    n->obj = l;
}

static void text_style(oui_node_t *n)
{
    lv_obj_t *l = n->obj;
    static const lv_font_t *const fonts[] = {
        &lv_font_montserrat_14, &lv_font_montserrat_20, &lv_font_montserrat_16, &lv_font_montserrat_12,
        &lv_font_montserrat_14, &lv_font_montserrat_14, &lv_font_montserrat_28, &lv_font_montserrat_14,
        &lv_font_montserrat_14, &lv_font_montserrat_14, &lv_font_montserrat_12,
    };
    lv_obj_set_style_text_font(l, fonts[n->variant], 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_TEXT_COLOR, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_BG_OPA, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_PAD_LEFT, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_PAD_RIGHT, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_PAD_TOP, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_PAD_BOTTOM, 0);
    lv_obj_remove_local_style_prop(l, LV_STYLE_RADIUS, 0);
    switch(n->variant) {
        case 3:
        case 4: lv_obj_set_style_text_color(l, muted_color(), 0); break;
        case 7: lv_obj_set_style_text_color(l, lv_palette_main(LV_PALETTE_RED), 0); break;
        case 8: lv_obj_set_style_text_color(l, lv_palette_main(LV_PALETTE_GREEN), 0); break;
        case 9: lv_obj_set_style_text_color(l, lv_palette_main(LV_PALETTE_AMBER), 0); break;
        case 10: /* tag: a small pill */
            lv_obj_set_style_bg_opa(l, LV_OPA_COVER, 0);
            lv_obj_set_style_bg_color(l, muted_color(), 0);
            lv_obj_set_style_text_color(l, lv_color_white(), 0);
            lv_obj_set_style_radius(l, LV_RADIUS_CIRCLE, 0);
            lv_obj_set_style_pad_hor(l, 8, 0);
            lv_obj_set_style_pad_ver(l, 2, 0);
            break;
        default: break;
    }
}

static int text_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "text") == 0) return set_label_text(n->obj, v, nv, false);
    if(strcmp(prop, "variant") == 0) {
        int i = nv == 1 ? word_index(v, text_variants) : -1;
        if(i < 0) return OUI_E_VALUE;
        n->variant = (uint8_t)i;
        text_style(n);
        oui_layout_child(n);
        return OUI_OK;
    }
    if(strcmp(prop, "align") == 0) {
        int i = nv == 1 ? word_index(v, (const char *const[]){"left", "center", "right", NULL}) : -1;
        static const lv_text_align_t a[] = {LV_TEXT_ALIGN_LEFT, LV_TEXT_ALIGN_CENTER, LV_TEXT_ALIGN_RIGHT};
        if(i < 0) return OUI_E_VALUE;
        lv_obj_set_style_text_align(n->obj, a[i], 0);
        return OUI_OK;
    }
    if(strcmp(prop, "color") == 0) {
        lv_color_t c;
        if(nv != 1) return OUI_E_VALUE;
        if(v->len == 0) {
            text_style(n);
            return OUI_OK;
        }
        if(!color_by_name(v->s, &c)) return OUI_E_VALUE;
        if(n->variant == 10) lv_obj_set_style_bg_color(n->obj, c, 0);
        else lv_obj_set_style_text_color(n->obj, c, 0);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void text_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "text", label_text(n->obj));
    if(n->variant) w_text(w, "variant", text_variants[n->variant]);
}

/* ------------------------------------------------------------------ */
/* button                                                              */
/* ------------------------------------------------------------------ */

static const char *const button_variants[] = {"primary", "secondary", "danger", "success", "ghost", NULL};

static void button_event(lv_event_t *e)
{
    oui_emit_click(lv_event_get_user_data(e));
}

static void button_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *b = lv_button_create(parent);
    if(!b) return;
    lv_obj_t *l = new_label(b, NULL);
    lv_obj_center(l);
    lv_obj_set_height(b, LV_SIZE_CONTENT);
    lv_obj_add_event_cb(b, button_event, LV_EVENT_CLICKED, n);
    n->obj = n->focus = b;
    n->label = l;
}

static int button_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    if(strcmp(prop, "variant") == 0) {
        int i = nv == 1 ? word_index(v, button_variants) : -1;
        if(i < 0) return OUI_E_VALUE;
        n->variant = (uint8_t)i;
        lv_obj_t *b = n->obj;
        lv_obj_remove_local_style_prop(b, LV_STYLE_BG_COLOR, 0);
        lv_obj_remove_local_style_prop(b, LV_STYLE_BG_OPA, 0);
        lv_obj_remove_local_style_prop(b, LV_STYLE_BORDER_WIDTH, 0);
        lv_obj_remove_local_style_prop(b, LV_STYLE_SHADOW_WIDTH, 0);
        switch(i) {
            case 1: lv_obj_set_style_bg_color(b, lv_palette_darken(LV_PALETTE_GREY, 2), 0); break;
            case 2: lv_obj_set_style_bg_color(b, lv_palette_main(LV_PALETTE_RED), 0); break;
            case 3: lv_obj_set_style_bg_color(b, lv_palette_main(LV_PALETTE_GREEN), 0); break;
            case 4:
                lv_obj_set_style_bg_opa(b, LV_OPA_TRANSP, 0);
                lv_obj_set_style_border_width(b, 1, 0);
                lv_obj_set_style_shadow_width(b, 0, 0);
                break;
            default: break;
        }
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void button_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    if(n->variant) w_text(w, "variant", button_variants[n->variant]);
}

/* ------------------------------------------------------------------ */
/* slider and knob: numeric inputs                                     */
/* ------------------------------------------------------------------ */

static int32_t numeric_get(const oui_node_t *n)
{
    int32_t idx = lv_obj_check_type(n->focus, &lv_arc_class) ? lv_arc_get_value(n->focus)
                                                             : lv_slider_get_value(n->focus);
    return n->min + idx * n->step;
}

static void numeric_show(oui_node_t *n)
{
    char buf[48];
    format_scaled(buf, sizeof(buf), numeric_get(n), n->dec, n->unit);
    lv_label_set_text(n->aux, buf);
}

static void numeric_event(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    numeric_show(n); /* local feedback, even with the gateway offline */
    oui_mark_change(n);
}

static void numeric_apply_range(oui_node_t *n, int32_t keep)
{
    int32_t s = steps_of(n);
    if(lv_obj_check_type(n->focus, &lv_arc_class)) {
        lv_arc_set_range(n->focus, 0, s);
        lv_arc_set_value(n->focus, index_of(n, keep));
    }
    else {
        lv_slider_set_range(n->focus, 0, s);
        lv_slider_set_value(n->focus, index_of(n, keep), LV_ANIM_OFF);
    }
    numeric_show(n);
}

static lv_obj_t *header_row(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *row = flex_box(parent, LV_FLEX_FLOW_ROW, 6);
    lv_obj_set_flex_align(row, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    n->label = new_label(row, NULL);
    lv_label_set_long_mode(n->label, LV_LABEL_LONG_DOT);
    lv_obj_set_flex_grow(n->label, 1);
    n->aux = new_label(row, NULL);
    return row;
}

static void slider_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 10);
    if(!o) return;
    lv_obj_set_style_pad_hor(o, 4, 0);
    lv_obj_set_style_pad_bottom(o, 6, 0);
    header_row(n, o);
    lv_obj_t *s = lv_slider_create(o);
    lv_obj_set_width(s, LV_PCT(100));
    n->obj = o;
    n->focus = s;
    n->min = 0;
    n->max = 100;
    n->step = 1;
    lv_slider_set_range(s, 0, 100);
    lv_obj_add_event_cb(s, numeric_event, LV_EVENT_VALUE_CHANGED, n);
    numeric_show(n);
}

static void knob_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 2);
    if(!o) return;
    lv_obj_set_flex_align(o, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *a = lv_arc_create(o);
    lv_obj_set_size(a, 92, 92);
    n->aux = new_label(a, &lv_font_montserrat_16);
    lv_obj_center(n->aux);
    n->label = new_label(o, &lv_font_montserrat_12);
    n->obj = o;
    n->focus = a;
    n->min = 0;
    n->max = 100;
    n->step = 1;
    lv_arc_set_range(a, 0, 100);
    lv_obj_add_event_cb(a, numeric_event, LV_EVENT_VALUE_CHANGED, n);
    numeric_show(n);
}

static int numeric_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    if(strcmp(prop, "unit") == 0) {
        int rc = set_unit(n, v, nv);
        if(rc == OUI_OK) numeric_show(n);
        return rc;
    }
    if(strcmp(prop, "range") == 0) {
        int32_t keep = numeric_get(n);
        int rc = parse_range(n, v, nv);
        if(rc == OUI_OK) numeric_apply_range(n, keep);
        return rc;
    }
    return OUI_E_PROP;
}

static int numeric_value(oui_node_t *n, const oui_tok_t *v)
{
    int32_t x;
    if(!oui_tok_int(v, &x)) return OUI_E_VALUE;
    numeric_apply_range(n, x);
    return OUI_OK;
}

static void numeric_read(oui_node_t *n, oui_event_t *ev) { ev->value = numeric_get(n); }

static void numeric_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    w_num(w, "value", numeric_get(n));
    w_num(w, "min", n->min);
    w_num(w, "max", n->max);
    w_num(w, "step", n->step);
    if(n->dec) w_num(w, "dec", n->dec);
    if(n->unit[0]) w_text(w, "unit", n->unit);
}

/* ------------------------------------------------------------------ */
/* switch and check: boolean inputs                                    */
/* ------------------------------------------------------------------ */

static void toggle_event(lv_event_t *e) { oui_mark_change(lv_event_get_user_data(e)); }

static void switch_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_ROW, 8);
    if(!o) return;
    lv_obj_set_flex_align(o, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    n->label = new_label(o, NULL);
    lv_label_set_long_mode(n->label, LV_LABEL_LONG_WRAP);
    lv_obj_set_flex_grow(n->label, 1);
    lv_obj_t *s = lv_switch_create(o);
    lv_obj_add_event_cb(s, toggle_event, LV_EVENT_VALUE_CHANGED, n);
    n->obj = o;
    n->focus = s;
}

static void check_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *c = lv_checkbox_create(parent);
    if(!c) return;
    lv_checkbox_set_text(c, "");
    lv_obj_add_event_cb(c, toggle_event, LV_EVENT_VALUE_CHANGED, n);
    n->obj = n->focus = c;
}

static int toggle_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") != 0) return OUI_E_PROP;
    if(n->label) return set_label_text(n->label, v, nv, false);
    if(nv != 1 || !v->quoted) return OUI_E_VALUE;
    lv_checkbox_set_text(n->focus, v->s);
    return OUI_OK;
}

static int toggle_value(oui_node_t *n, const oui_tok_t *v)
{
    bool b;
    if(!oui_tok_bool(v, &b)) return OUI_E_VALUE;
    if(b) lv_obj_add_state(n->focus, LV_STATE_CHECKED);
    else lv_obj_remove_state(n->focus, LV_STATE_CHECKED);
    return OUI_OK;
}

static void toggle_read(oui_node_t *n, oui_event_t *ev) { ev->value = lv_obj_has_state(n->focus, LV_STATE_CHECKED); }

static void toggle_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", n->label ? label_text(n->label) : lv_checkbox_get_text(n->focus));
    w_bool(w, "value", lv_obj_has_state(n->focus, LV_STATE_CHECKED));
}

/* ------------------------------------------------------------------ */
/* input: text field                                                   */
/* ------------------------------------------------------------------ */

static const char *const input_modes[] = {"text", "password", "number", "email", "multiline", NULL};

static void input_event(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    lv_obj_t *kb = oui_cfg(n->ui)->keyboard;
    switch(lv_event_get_code(e)) {
        case LV_EVENT_VALUE_CHANGED: oui_mark_change(n); break;
        case LV_EVENT_FOCUSED:
            if(kb) {
                lv_keyboard_set_textarea(kb, n->focus);
                lv_obj_remove_flag(kb, LV_OBJ_FLAG_HIDDEN);
            }
            break;
        case LV_EVENT_DEFOCUSED:
        case LV_EVENT_READY:
            if(kb && lv_keyboard_get_textarea(kb) == n->focus) {
                lv_keyboard_set_textarea(kb, NULL);
                lv_obj_add_flag(kb, LV_OBJ_FLAG_HIDDEN);
            }
            break;
        default: break;
    }
}

static void input_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 4);
    if(!o) return;
    n->label = new_label(o, NULL);
    lv_obj_add_flag(n->label, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *ta = lv_textarea_create(o);
    lv_textarea_set_one_line(ta, true);
    lv_obj_set_width(ta, LV_PCT(100));
    lv_textarea_set_max_length(ta, oui_cfg(n->ui)->max_text);
    lv_obj_add_event_cb(ta, input_event, LV_EVENT_VALUE_CHANGED, n);
    lv_obj_add_event_cb(ta, input_event, LV_EVENT_FOCUSED, n);
    lv_obj_add_event_cb(ta, input_event, LV_EVENT_DEFOCUSED, n);
    lv_obj_add_event_cb(ta, input_event, LV_EVENT_READY, n);
    n->aux = new_label(o, &lv_font_montserrat_12);
    lv_obj_set_style_text_color(n->aux, lv_palette_main(LV_PALETTE_RED), 0);
    lv_obj_add_flag(n->aux, LV_OBJ_FLAG_HIDDEN);
    n->obj = o;
    n->focus = ta;
}

static int input_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    int32_t i;
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, true);
    if(strcmp(prop, "error") == 0) {
        int rc = set_label_text(n->aux, v, nv, true);
        if(rc == OUI_OK) {
            lv_color_t red = lv_palette_main(LV_PALETTE_RED);
            if(v->len) lv_obj_set_style_border_color(n->focus, red, 0);
            else lv_obj_remove_local_style_prop(n->focus, LV_STYLE_BORDER_COLOR, 0);
        }
        return rc;
    }
    if(strcmp(prop, "placeholder") == 0) {
        if(nv != 1 || !v->quoted) return OUI_E_VALUE;
        lv_textarea_set_placeholder_text(n->focus, v->s);
        return OUI_OK;
    }
    if(strcmp(prop, "maxlen") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 1 || i > oui_cfg(n->ui)->max_text) return OUI_E_VALUE;
        lv_textarea_set_max_length(n->focus, (uint32_t)i);
        return OUI_OK;
    }
    if(strcmp(prop, "mode") == 0) {
        int m = nv == 1 ? word_index(v, input_modes) : -1;
        if(m < 0) return OUI_E_VALUE;
        n->variant = (uint8_t)m;
        lv_textarea_set_password_mode(n->focus, m == 1);
        lv_textarea_set_accepted_chars(n->focus, m == 2 ? "0123456789.-+eE" : NULL);
        lv_textarea_set_one_line(n->focus, m != 4);
        if(m == 4) lv_obj_set_height(n->focus, 76);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static int input_value(oui_node_t *n, const oui_tok_t *v)
{
    if(strcmp(lv_textarea_get_text(n->focus), v->s) != 0) lv_textarea_set_text(n->focus, v->s);
    return OUI_OK;
}

static void input_read(oui_node_t *n, oui_event_t *ev)
{
    ev->is_text = true;
    ev->text = lv_textarea_get_text(n->focus);
}

static void input_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    w_text(w, "placeholder", lv_textarea_get_placeholder_text(n->focus));
    w_text(w, "value", lv_textarea_get_text(n->focus));
    if(n->variant) w_text(w, "mode", input_modes[n->variant]);
    const char *err = label_text(n->aux);
    if(err[0]) w_text(w, "error", err);
}

/* Index of key in a NUL-separated key buffer of n entries, or -1. */
static int key_index(const char *keys, uint32_t n, const char *key)
{
    for(uint32_t i = 0; keys && i < n; i++) {
        if(strcmp(keys, key) == 0) return (int)i;
        keys += strlen(keys) + 1;
    }
    return -1;
}

/* ------------------------------------------------------------------ */
/* select and list: one choice from keyed options                      */
/* ------------------------------------------------------------------ */

static const char *opt_key(const oui_node_t *n, uint32_t index)
{
    const char *k = n->opts;
    for(uint32_t i = 0; k && i < n->nopts; i++) {
        if(i == index) return k;
        k += strlen(k) + 1;
    }
    return NULL;
}


/*
 * Replace the keys from `SET id opts key label key label ...`. `sel` is the
 * selected index before the change; on return it is the index of the same key
 * in the new options, or -1. Returns the option count or an error.
 */
static int replace_keys(oui_node_t *n, oui_tok_t *v, int nv, int *sel)
{
    if(nv % 2 || nv / 2 > oui_cfg(n->ui)->max_options) return OUI_E_VALUE;
    size_t total = 0;
    for(int i = 0; i < nv; i++) {
        if(!v[i].quoted) return OUI_E_VALUE;
        if(i % 2 == 0) total += (size_t)v[i].len + 1;
    }
    char *keys = total ? lv_malloc(total) : NULL;
    if(total && !keys) return OUI_E_MEMORY;
    char *p = keys;
    for(int i = 0; i < nv; i += 2) {
        memcpy(p, v[i].s, (size_t)v[i].len + 1);
        p += v[i].len + 1;
    }
    const char *old = *sel >= 0 ? opt_key(n, (uint32_t)*sel) : NULL;
    *sel = old ? key_index(keys, (uint32_t)(nv / 2), old) : -1;
    lv_free(n->opts);
    n->opts = keys;
    n->nopts = (uint8_t)(nv / 2);
    return nv / 2;
}

static void choice_release(oui_node_t *n)
{
    lv_free(n->opts);
    lv_free(n->text2);
    n->opts = n->text2 = NULL;
}

static void select_event(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    n->flags |= OUI_N_HASVAL;
    lv_dropdown_set_text(n->focus, NULL);
    oui_mark_change(n);
}

static void select_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 4);
    if(!o) return;
    n->label = new_label(o, NULL);
    lv_obj_add_flag(n->label, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *dd = lv_dropdown_create(o);
    lv_obj_set_width(dd, LV_PCT(100));
    lv_dropdown_set_options(dd, "");
    lv_dropdown_set_text(dd, "");
    lv_obj_add_event_cb(dd, select_event, LV_EVENT_VALUE_CHANGED, n);
    n->obj = o;
    n->focus = dd;
}

static void select_show(oui_node_t *n)
{
    lv_dropdown_set_text(n->focus, (n->flags & OUI_N_HASVAL) ? NULL : (n->text2 ? n->text2 : ""));
}

static int select_choose(oui_node_t *n, const char *key)
{
    int i = key[0] ? key_index(n->opts, n->nopts, key) : -1;
    if(i < 0) n->flags &= (uint8_t)~OUI_N_HASVAL;
    else {
        n->flags |= OUI_N_HASVAL;
        lv_dropdown_set_selected(n->focus, (uint32_t)i);
    }
    select_show(n);
    return OUI_OK;
}

static int select_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, true);
    if(strcmp(prop, "placeholder") == 0) {
        if(nv != 1 || !v->quoted) return OUI_E_VALUE;
        char *copy = lv_malloc((size_t)v->len + 1);
        if(!copy) return OUI_E_MEMORY;
        memcpy(copy, v->s, (size_t)v->len + 1);
        lv_free(n->text2);
        n->text2 = copy;
        select_show(n);
        return OUI_OK;
    }
    if(strcmp(prop, "opts") == 0) {
        int sel = (n->flags & OUI_N_HASVAL) ? (int)lv_dropdown_get_selected(n->focus) : -1;
        int count = replace_keys(n, v, nv, &sel);
        if(count < 0) return count;
        size_t total = 1;
        for(int i = 1; i < nv; i += 2) total += (size_t)v[i].len + 1;
        char *labels = lv_malloc(total);
        if(!labels) return OUI_E_MEMORY;
        char *p = labels;
        for(int i = 1; i < nv; i += 2) {
            for(uint16_t c = 0; c < v[i].len; c++) *p++ = v[i].s[c] == '\n' ? ' ' : v[i].s[c];
            if(i + 2 < nv) *p++ = '\n';
        }
        *p = '\0';
        lv_dropdown_set_options(n->focus, labels);
        lv_free(labels);
        if(sel < 0) n->flags &= (uint8_t)~OUI_N_HASVAL;
        else lv_dropdown_set_selected(n->focus, (uint32_t)sel);
        select_show(n);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static int select_value(oui_node_t *n, const oui_tok_t *v) { return select_choose(n, v->s); }

static void choice_read(oui_node_t *n, oui_event_t *ev)
{
    ev->is_text = true;
    ev->text = "";
    if(n->flags & OUI_N_HASVAL) {
        /* select: the dropdown's selection; list: the index kept in `max` */
        uint32_t sel = n->focus ? lv_dropdown_get_selected(n->focus) : (uint32_t)n->max;
        const char *k = opt_key(n, sel);
        if(k) ev->text = k;
    }
}

static void choice_dump_opts(oui_node_t *n, oui_writer_t *w)
{
    oui_w_key(w, "options");
    oui_w_raw(w, "[");
    for(uint32_t i = 0; i < n->nopts; i++) {
        if(i) oui_w_raw(w, ",");
        oui_w_str(w, opt_key(n, i));
    }
    oui_w_raw(w, "]");
}

static void select_dump(oui_node_t *n, oui_writer_t *w)
{
    oui_event_t ev;
    choice_read(n, &ev);
    w_text(w, "label", label_text(n->label));
    w_text(w, "value", ev.text);
    choice_dump_opts(n, w);
    if(!(n->flags & OUI_N_HASVAL)) w_text(w, "shown", n->text2 ? n->text2 : "");
}

/* list: selectable rows; `max` holds the selected index. */
static void list_mark(oui_node_t *n)
{
    uint32_t c = lv_obj_get_child_count(n->content);
    for(uint32_t i = 0; i < c; i++) {
        lv_obj_t *b = lv_obj_get_child(n->content, (int32_t)i);
        bool on = (n->flags & OUI_N_HASVAL) && (uint32_t)(uintptr_t)lv_obj_get_user_data(b) == (uint32_t)n->max;
        if(on) lv_obj_add_state(b, LV_STATE_CHECKED);
        else lv_obj_remove_state(b, LV_STATE_CHECKED);
    }
}

static void list_event(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    lv_obj_t *b = lv_event_get_target(e);
    uint32_t idx = (uint32_t)(uintptr_t)lv_obj_get_user_data(b);
    if((n->flags & OUI_N_HASVAL) && (uint32_t)n->max == idx) return;
    n->max = (int32_t)idx;
    n->flags |= OUI_N_HASVAL;
    list_mark(n);
    oui_mark_change(n);
}

static void list_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 4);
    if(!o) return;
    n->label = new_label(o, NULL);
    lv_obj_add_flag(n->label, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *items = lv_list_create(o);
    lv_obj_set_size(items, LV_PCT(100), LV_SIZE_CONTENT);
    lv_obj_remove_flag(items, LV_OBJ_FLAG_SCROLLABLE);
    n->obj = o;
    n->content = items; /* not a container kind: holds only the option rows */
}

static int list_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, true);
    if(strcmp(prop, "opts") != 0) return OUI_E_PROP;
    int sel = (n->flags & OUI_N_HASVAL) ? n->max : -1;
    int count = replace_keys(n, v, nv, &sel);
    if(count < 0) return count;
    lv_obj_clean(n->content);
    for(int i = 0; i < count; i++) {
        lv_obj_t *b = lv_list_add_button(n->content, NULL, v[2 * i + 1].s);
        lv_obj_set_user_data(b, (void *)(uintptr_t)i);
        lv_obj_add_event_cb(b, list_event, LV_EVENT_CLICKED, n);
        add_to_group(n, b);
        if(n->flags & OUI_N_DISABLED) lv_obj_add_state(b, LV_STATE_DISABLED);
    }
    if(sel < 0) n->flags &= (uint8_t)~OUI_N_HASVAL;
    else n->max = sel;
    list_mark(n);
    return OUI_OK;
}

static int list_value(oui_node_t *n, const oui_tok_t *v)
{
    int i = v->len ? key_index(n->opts, n->nopts, v->s) : -1;
    if(i < 0) n->flags &= (uint8_t)~OUI_N_HASVAL;
    else {
        n->max = i;
        n->flags |= OUI_N_HASVAL;
    }
    list_mark(n);
    return OUI_OK;
}

static int list_focusables(oui_node_t *n, lv_obj_t **out, int cap)
{
    uint32_t c = lv_obj_get_child_count(n->content);
    int k = 0;
    for(uint32_t i = 0; i < c && k < cap; i++) out[k++] = lv_obj_get_child(n->content, (int32_t)i);
    return k;
}

static void list_dump(oui_node_t *n, oui_writer_t *w)
{
    oui_event_t ev;
    choice_read(n, &ev);
    w_text(w, "label", label_text(n->label));
    w_text(w, "value", ev.text);
    choice_dump_opts(n, w);
}

/* ------------------------------------------------------------------ */
/* Display-only kinds                                                  */
/* ------------------------------------------------------------------ */

static void progress_show(oui_node_t *n)
{
    char buf[48];
    int32_t v = n->min + lv_bar_get_value(n->focus) * n->step;
    format_scaled(buf, sizeof(buf), v, n->dec, n->unit);
    lv_label_set_text(n->aux, buf);
}

static void progress_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 6);
    if(!o) return;
    header_row(n, o);
    lv_obj_t *bar = lv_bar_create(o);
    lv_obj_set_size(bar, LV_PCT(100), 10);
    n->obj = o;
    n->focus = bar; /* the bar holds the value; it is not focusable */
    n->min = 0;
    n->max = 100;
    n->step = 1;
    lv_bar_set_range(bar, 0, 100);
    progress_show(n);
}

static int progress_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    int32_t x;
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    if(strcmp(prop, "unit") == 0) {
        int rc = set_unit(n, v, nv);
        if(rc == OUI_OK) progress_show(n);
        return rc;
    }
    if(strcmp(prop, "range") == 0) {
        int32_t keep = n->min + lv_bar_get_value(n->focus) * n->step;
        int rc = parse_range(n, v, nv);
        if(rc != OUI_OK) return rc;
        lv_bar_set_range(n->focus, 0, steps_of(n));
        lv_bar_set_value(n->focus, index_of(n, keep), LV_ANIM_OFF);
        progress_show(n);
        return OUI_OK;
    }
    if(strcmp(prop, "value") == 0) {
        if(nv != 1 || !oui_tok_int(v, &x)) return OUI_E_VALUE;
        lv_bar_set_value(n->focus, index_of(n, x), LV_ANIM_ON);
        progress_show(n);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void progress_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    w_num(w, "value", n->min + lv_bar_get_value(n->focus) * n->step);
    w_num(w, "min", n->min);
    w_num(w, "max", n->max);
}

static void led_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_ROW, 8);
    if(!o) return;
    lv_obj_set_flex_align(o, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *led = lv_led_create(o);
    lv_obj_set_size(led, 14, 14);
    lv_led_off(led);
    n->label = new_label(o, NULL);
    n->obj = o;
    n->aux = led;
}

static int led_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    bool b;
    lv_color_t c;
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    if(strcmp(prop, "on") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        if(b) lv_led_on(n->aux);
        else lv_led_off(n->aux);
        n->variant = b;
        return OUI_OK;
    }
    if(strcmp(prop, "color") == 0) {
        if(nv != 1 || !color_by_name(v->s, &c)) return OUI_E_VALUE;
        lv_led_set_color(n->aux, c);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void led_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    w_bool(w, "on", n->variant != 0);
}

static void spinner_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_ROW, 8);
    if(!o) return;
    lv_obj_set_flex_align(o, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *s = lv_spinner_create(o);
    lv_obj_set_size(s, 22, 22);
    lv_obj_set_style_arc_width(s, 3, LV_PART_MAIN);
    lv_obj_set_style_arc_width(s, 3, LV_PART_INDICATOR);
    n->label = new_label(o, NULL);
    n->obj = o;
}

static int label_only_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    return OUI_E_PROP;
}

static void label_only_dump(oui_node_t *n, oui_writer_t *w) { w_text(w, "label", label_text(n->label)); }

static void metric_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 0);
    if(!o) return;
    n->label = new_label(o, &lv_font_montserrat_12);
    lv_obj_set_style_text_color(n->label, muted_color(), 0);
    n->aux = new_label(o, &lv_font_montserrat_28);
    n->obj = o;
}

static int metric_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    lv_color_t c;
    if(strcmp(prop, "label") == 0) return set_label_text(n->label, v, nv, false);
    if(strcmp(prop, "value") == 0) return set_label_text(n->aux, v, nv, false);
    if(strcmp(prop, "color") == 0) {
        if(nv != 1) return OUI_E_VALUE;
        if(v->len == 0) lv_obj_remove_local_style_prop(n->aux, LV_STYLE_TEXT_COLOR, 0);
        else if(color_by_name(v->s, &c)) lv_obj_set_style_text_color(n->aux, c, 0);
        else return OUI_E_VALUE;
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void metric_dump(oui_node_t *n, oui_writer_t *w)
{
    w_text(w, "label", label_text(n->label));
    w_text(w, "value", label_text(n->aux));
}

static void diag_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_ROW, 6);
    if(!o) return;
    lv_color_t red = lv_palette_main(LV_PALETTE_RED);
    lv_obj_set_style_border_width(o, 1, 0);
    lv_obj_set_style_border_color(o, red, 0);
    lv_obj_set_style_radius(o, 6, 0);
    lv_obj_set_style_pad_all(o, 6, 0);
    lv_obj_t *icon = new_label(o, NULL);
    lv_label_set_text(icon, LV_SYMBOL_WARNING);
    lv_obj_set_style_text_color(icon, red, 0);
    n->label = new_label(o, &lv_font_montserrat_12);
    lv_label_set_long_mode(n->label, LV_LABEL_LONG_WRAP);
    lv_obj_set_flex_grow(n->label, 1);
    n->obj = o;
}

static int diag_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    if(strcmp(prop, "text") == 0) return set_label_text(n->label, v, nv, false);
    return OUI_E_PROP;
}

static void diag_dump(oui_node_t *n, oui_writer_t *w) { w_text(w, "text", label_text(n->label)); }

static void divider_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = lv_obj_create(parent);
    if(!o) return;
    plain(o);
    lv_obj_set_size(o, LV_PCT(100), 1);
    lv_obj_set_style_bg_opa(o, LV_OPA_40, 0);
    lv_obj_set_style_bg_color(o, muted_color(), 0);
    n->obj = o;
}

static int no_props(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    (void)n;
    (void)prop;
    (void)v;
    (void)nv;
    return OUI_E_PROP;
}

/* ------------------------------------------------------------------ */
/* Data display: chart, pie, table                                     */
/* ------------------------------------------------------------------ */

#define SERIES_MAX 4
#define POINTS_MAX 64
#define SLICES_MAX 8
#define TABLE_COLS_MAX 8
#define TABLE_ROWS_MAX 64

static const lv_palette_t series_palette[] = {LV_PALETTE_BLUE,   LV_PALETTE_ORANGE, LV_PALETTE_GREEN,
                                              LV_PALETTE_PURPLE, LV_PALETTE_RED,    LV_PALETTE_TEAL,
                                              LV_PALETTE_AMBER,  LV_PALETTE_PINK};

static lv_color_t series_color(uint32_t i) { return lv_palette_main(series_palette[i % SLICES_MAX]); }

/* A small swatch and a label: one legend entry. */
static void legend_entry(lv_obj_t *row, lv_color_t c, const char *text)
{
    lv_obj_t *e = flex_box(row, LV_FLEX_FLOW_ROW, 4);
    if(!e) return;
    lv_obj_set_size(e, LV_SIZE_CONTENT, LV_SIZE_CONTENT);
    lv_obj_set_flex_align(e, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *sw = lv_obj_create(e);
    plain(sw);
    lv_obj_set_size(sw, 10, 10);
    lv_obj_set_style_radius(sw, 2, 0);
    lv_obj_set_style_bg_opa(sw, LV_OPA_COVER, 0);
    lv_obj_set_style_bg_color(sw, c, 0);
    lv_obj_t *l = new_label(e, &lv_font_montserrat_12);
    lv_label_set_text(l, text);
}

/* Value tokens: integers, or the word none for a missing point. */
static bool tok_point(const oui_tok_t *t, int32_t *out)
{
    if(oui_tok_is(t, "none")) {
        *out = LV_CHART_POINT_NONE;
        return true;
    }
    return oui_tok_int(t, out) && *out != LV_CHART_POINT_NONE;
}

static const char *const chart_types[] = {"line", "bar", "area", NULL};

static lv_chart_series_t *chart_series(lv_obj_t *chart, uint32_t index)
{
    lv_chart_series_t *s = lv_chart_get_series_next(chart, NULL);
    for(uint32_t i = 0; s && i < index; i++) s = lv_chart_get_series_next(chart, s);
    return s;
}

static uint32_t chart_series_count(lv_obj_t *chart)
{
    uint32_t c = 0;
    for(lv_chart_series_t *s = lv_chart_get_series_next(chart, NULL); s; s = lv_chart_get_series_next(chart, s)) c++;
    return c;
}

static void chart_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 4);
    if(!o) return;
    n->label = flex_box(o, LV_FLEX_FLOW_ROW_WRAP, 10); /* legend */
    lv_obj_add_flag(n->label, LV_OBJ_FLAG_HIDDEN);
    lv_obj_t *c = lv_chart_create(o);
    lv_obj_set_size(c, LV_PCT(100), 120);
    lv_obj_remove_flag(c, LV_OBJ_FLAG_CLICKABLE);
    lv_obj_set_style_pad_all(c, 6, 0);
    lv_obj_set_style_size(c, 0, 0, LV_PART_INDICATOR); /* no point markers on lines */
    lv_obj_set_style_line_width(c, 2, LV_PART_ITEMS);
    lv_obj_set_style_pad_column(c, 2, 0); /* between bars of a group */
    lv_chart_set_div_line_count(c, 4, 0);
    lv_chart_set_point_count(c, 0);
    n->focus = c; /* holds the data; not focusable */
    n->aux = flex_box(o, LV_FLEX_FLOW_ROW, 0); /* x labels */
    n->obj = o;
}

static void chart_labels(oui_node_t *n, oui_tok_t *v, int nv)
{
    lv_obj_clean(n->aux);
    bool bar = lv_chart_get_type(n->focus) == LV_CHART_TYPE_BAR;
    lv_obj_set_style_flex_main_place(n->aux, bar ? LV_FLEX_ALIGN_START : LV_FLEX_ALIGN_SPACE_BETWEEN, 0);
    int every = nv > 8 ? (nv + 7) / 8 : 1; /* at most 8 readable labels */
    for(int i = 0; i < nv; i++) {
        bool shown = i % every == 0 || (!bar && i == nv - 1);
        if(!bar && !shown) continue;
        lv_obj_t *l = new_label(n->aux, &lv_font_montserrat_12);
        lv_obj_set_style_text_color(l, muted_color(), 0);
        lv_label_set_text(l, shown ? v[i].s : "");
        if(bar) { /* one equal slot per bar group, text centered under it */
            lv_obj_set_flex_grow(l, 1);
            lv_obj_set_width(l, 1);
            lv_obj_set_style_text_align(l, LV_TEXT_ALIGN_CENTER, 0);
            lv_label_set_long_mode(l, LV_LABEL_LONG_CLIP);
        }
    }
}

static int chart_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    lv_obj_t *c = n->focus;
    int32_t i, a, b;
    if(strcmp(prop, "type") == 0) {
        int t = nv == 1 ? word_index(v, chart_types) : -1;
        if(t < 0) return OUI_E_VALUE;
        lv_chart_set_type(c, t == 1 ? LV_CHART_TYPE_BAR : LV_CHART_TYPE_LINE);
        lv_obj_set_style_line_width(c, t == 2 ? 3 : 2, LV_PART_ITEMS);
        n->variant = (uint8_t)t;
        return OUI_OK;
    }
    if(strcmp(prop, "points") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > POINTS_MAX) return OUI_E_VALUE;
        lv_chart_set_point_count(c, (uint32_t)i);
        return OUI_OK;
    }
    if(strcmp(prop, "range") == 0) { /* min max of the value axis, scaled like the values */
        if(nv != 2 || !oui_tok_int(&v[0], &a) || !oui_tok_int(&v[1], &b) || b <= a) return OUI_E_VALUE;
        lv_chart_set_range(c, LV_CHART_AXIS_PRIMARY_Y, a, b);
        return OUI_OK;
    }
    if(prop[0] == 's' && prop[1] >= '0' && prop[1] < '0' + SERIES_MAX && prop[2] == '\0') {
        /* s0..s3: one value per point (or none), series added in order */
        i = prop[1] - '0';
        uint32_t have = chart_series_count(c);
        if((uint32_t)i > have) return OUI_E_VALUE;
        if((uint32_t)nv > lv_chart_get_point_count(c)) return OUI_E_VALUE;
        for(int k = 0; k < nv; k++)
            if(!tok_point(&v[k], &a)) return OUI_E_VALUE;
        lv_chart_series_t *s = (uint32_t)i == have ? lv_chart_add_series(c, series_color((uint32_t)i), LV_CHART_AXIS_PRIMARY_Y)
                                                 : chart_series(c, (uint32_t)i);
        if(!s) return OUI_E_MEMORY;
        lv_chart_set_all_value(c, s, LV_CHART_POINT_NONE);
        for(int k = 0; k < nv; k++) {
            tok_point(&v[k], &a);
            lv_chart_set_value_by_id(c, s, (uint32_t)k, a);
        }
        lv_chart_refresh(c);
        return OUI_OK;
    }
    if(strcmp(prop, "nseries") == 0) { /* drop series beyond this count */
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > SERIES_MAX) return OUI_E_VALUE;
        for(uint32_t have = chart_series_count(c); have > (uint32_t)i; have--)
            lv_chart_remove_series(c, chart_series(c, have - 1));
        return OUI_OK;
    }
    if(strcmp(prop, "labels") == 0) {
        for(int k = 0; k < nv; k++)
            if(!v[k].quoted) return OUI_E_VALUE;
        if(nv > POINTS_MAX) return OUI_E_VALUE;
        chart_labels(n, v, nv);
        return OUI_OK;
    }
    if(strcmp(prop, "legend") == 0) {
        if(nv > SERIES_MAX) return OUI_E_VALUE;
        for(int k = 0; k < nv; k++)
            if(!v[k].quoted) return OUI_E_VALUE;
        lv_obj_clean(n->label);
        for(int k = 0; k < nv; k++) legend_entry(n->label, series_color((uint32_t)k), v[k].s);
        if(nv) lv_obj_remove_flag(n->label, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_add_flag(n->label, LV_OBJ_FLAG_HIDDEN);
        return OUI_OK;
    }
    if(strcmp(prop, "height") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 40 || i > 400) return OUI_E_VALUE;
        lv_obj_set_height(c, i);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void chart_dump(oui_node_t *n, oui_writer_t *w)
{
    lv_obj_t *c = n->focus;
    w_text(w, "type", chart_types[n->variant]);
    uint32_t pts = lv_chart_get_point_count(c);
    w_num(w, "points", (int32_t)pts);
    oui_w_key(w, "series");
    oui_w_raw(w, "[");
    uint32_t si = 0;
    for(lv_chart_series_t *s = lv_chart_get_series_next(c, NULL); s; s = lv_chart_get_series_next(c, s), si++) {
        oui_w_raw(w, si ? ",[" : "[");
        int32_t *y = lv_chart_get_y_array(c, s);
        for(uint32_t k = 0; k < pts; k++) {
            if(k) oui_w_raw(w, ",");
            if(y[k] == LV_CHART_POINT_NONE) oui_w_raw(w, "null");
            else oui_w_int(w, y[k]);
        }
        oui_w_raw(w, "]");
    }
    oui_w_raw(w, "]");
}

/* pie: up to 8 slices drawn as arcs, with a legend of shares. */
static void pie_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_ROW, 12);
    if(!o) return;
    lv_obj_set_flex_align(o, LV_FLEX_ALIGN_START, LV_FLEX_ALIGN_CENTER, LV_FLEX_ALIGN_CENTER);
    lv_obj_t *pie = lv_obj_create(o);
    plain(pie);
    lv_obj_set_size(pie, 96, 96);
    n->focus = pie;
    n->aux = flex_box(o, LV_FLEX_FLOW_COLUMN, 2); /* legend */
    lv_obj_set_flex_grow(n->aux, 1);
    lv_obj_set_width(n->aux, 1);
    n->obj = o;
}

static int pie_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    bool b;
    if(strcmp(prop, "donut") == 0) {
        if(nv != 1 || !oui_tok_bool(v, &b)) return OUI_E_VALUE;
        n->variant = b;
        uint32_t cnt = lv_obj_get_child_count(n->focus);
        for(uint32_t i = 0; i < cnt; i++)
            lv_obj_set_style_arc_width(lv_obj_get_child(n->focus, (int32_t)i), b ? 16 : 48, LV_PART_INDICATOR);
        return OUI_OK;
    }
    if(strcmp(prop, "slices") == 0) { /* label value label value ...: values >= 0, scaled alike */
        if(nv % 2 || nv / 2 > SLICES_MAX) return OUI_E_VALUE;
        int64_t total = 0;
        int32_t x;
        for(int k = 0; k < nv; k += 2) {
            if(!v[k].quoted || !oui_tok_int(&v[k + 1], &x) || x < 0) return OUI_E_VALUE;
            total += x;
        }
        lv_obj_clean(n->focus);
        lv_obj_clean(n->aux);
        int32_t start = 0;
        int64_t sum = 0;
        for(int k = 0; k < nv; k += 2) {
            oui_tok_int(&v[k + 1], &x);
            sum += x;
            int32_t end = total ? (int32_t)(sum * 360 / total) : 0;
            lv_color_t c = series_color((uint32_t)k / 2);
            if(end > start) {
                lv_obj_t *a = lv_arc_create(n->focus);
                lv_obj_set_size(a, LV_PCT(100), LV_PCT(100));
                lv_obj_set_style_pad_all(a, 0, 0);
                lv_obj_remove_style(a, NULL, LV_PART_KNOB);
                lv_obj_remove_flag(a, LV_OBJ_FLAG_CLICKABLE);
                lv_obj_set_style_arc_opa(a, LV_OPA_TRANSP, LV_PART_MAIN);
                lv_obj_set_style_arc_rounded(a, false, LV_PART_INDICATOR);
                lv_obj_set_style_arc_width(a, n->variant ? 16 : 48, LV_PART_INDICATOR);
                lv_obj_set_style_arc_color(a, c, LV_PART_INDICATOR);
                lv_arc_set_rotation(a, 270);
                lv_arc_set_bg_angles(a, 0, 360);
                lv_arc_set_angles(a, start, end);
            }
            char buf[64];
            int pct = total ? (int)((x * 1000 / total + 5) / 10) : 0;
            lv_snprintf(buf, sizeof(buf), "%s  %d%%", v[k].s, pct);
            legend_entry(n->aux, c, buf);
            start = end;
        }
        n->nopts = (uint8_t)(nv / 2);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void pie_dump(oui_node_t *n, oui_writer_t *w)
{
    w_num(w, "slices", n->nopts);
    w_bool(w, "donut", n->variant != 0);
}

/* table: lv_table, header in row 0, rows set one at a time. */
static void table_fit(lv_obj_t *t)
{
    uint32_t cols = lv_table_get_column_count(t);
    int32_t w = lv_obj_get_content_width(t);
    if(cols && w > 0)
        for(uint32_t c = 0; c < cols; c++) lv_table_set_column_width(t, c, w / (int32_t)cols);
}

static void table_size_cb(lv_event_t *e) { table_fit(lv_event_get_target(e)); }

static void table_draw_cb(lv_event_t *e)
{
    lv_draw_task_t *task = lv_event_get_draw_task(e);
    lv_draw_dsc_base_t *base = lv_draw_task_get_draw_dsc(task);
    if(base->part != LV_PART_ITEMS) return;
    if(base->id1 == 0) { /* header row */
        lv_draw_fill_dsc_t *f = lv_draw_task_get_fill_dsc(task);
        if(f) {
            f->color = lv_color_mix(lv_palette_main(LV_PALETTE_BLUE), f->color, LV_OPA_20);
            f->opa = LV_OPA_COVER;
        }
        lv_draw_label_dsc_t *l = lv_draw_task_get_label_dsc(task);
        if(l) l->color = lv_palette_darken(LV_PALETTE_BLUE, 2);
    }
    else if(base->id1 % 2 == 0) { /* zebra rows */
        lv_draw_fill_dsc_t *f = lv_draw_task_get_fill_dsc(task);
        if(f) {
            f->color = lv_color_mix(lv_palette_main(LV_PALETTE_GREY), f->color, LV_OPA_10);
            f->opa = LV_OPA_COVER;
        }
    }
}

static void table_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *t = lv_table_create(parent);
    if(!t) return;
    lv_obj_set_style_text_font(t, &lv_font_montserrat_12, LV_PART_ITEMS);
    lv_obj_set_style_pad_all(t, 4, LV_PART_ITEMS);
    lv_obj_set_style_pad_all(t, 0, 0);
    lv_obj_set_height(t, LV_SIZE_CONTENT);
    lv_obj_set_style_max_height(t, 220, 0);
    lv_table_set_column_count(t, 1);
    lv_table_set_row_count(t, 0);
    lv_obj_add_flag(t, LV_OBJ_FLAG_SEND_DRAW_TASK_EVENTS);
    lv_obj_add_event_cb(t, table_draw_cb, LV_EVENT_DRAW_TASK_ADDED, NULL);
    lv_obj_add_event_cb(t, table_size_cb, LV_EVENT_SIZE_CHANGED, NULL);
    n->obj = n->focus = t;
}

static int table_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    lv_obj_t *t = n->focus;
    int32_t i;
    if(strcmp(prop, "cols") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 1 || i > TABLE_COLS_MAX) return OUI_E_VALUE;
        lv_table_set_column_count(t, (uint32_t)i);
        table_fit(t);
        return OUI_OK;
    }
    if(strcmp(prop, "rows") == 0) { /* keep this many rows, header included */
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > TABLE_ROWS_MAX) return OUI_E_VALUE;
        if((uint32_t)i < lv_table_get_row_count(t)) lv_table_set_row_count(t, (uint32_t)i);
        return OUI_OK;
    }
    if(prop[0] == 'r' && prop[1] >= '0' && prop[1] <= '9') { /* r0..r63: one string per column, r0 the header */
        int32_t r = 0;
        const char *d = prop + 1;
        for(; *d >= '0' && *d <= '9' && r < TABLE_ROWS_MAX; d++) r = r * 10 + (*d - '0');
        if(*d || r >= TABLE_ROWS_MAX || (prop[1] == '0' && prop[2])) return OUI_E_PROP;
        uint32_t cols = lv_table_get_column_count(t);
        if((uint32_t)r > lv_table_get_row_count(t) || (uint32_t)nv > cols) return OUI_E_VALUE;
        for(int k = 0; k < nv; k++)
            if(!v[k].quoted) return OUI_E_VALUE;
        if((uint32_t)r == lv_table_get_row_count(t)) lv_table_set_row_count(t, (uint32_t)r + 1);
        for(uint32_t c = 0; c < cols; c++) lv_table_set_cell_value(t, (uint32_t)r, c, (int)c < nv ? v[c].s : "");
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void table_dump(oui_node_t *n, oui_writer_t *w)
{
    lv_obj_t *t = n->focus;
    uint32_t rows = lv_table_get_row_count(t), cols = lv_table_get_column_count(t);
    w_num(w, "cols", (int32_t)cols);
    oui_w_key(w, "cells");
    oui_w_raw(w, "[");
    for(uint32_t r = 0; r < rows; r++) {
        oui_w_raw(w, r ? ",[" : "[");
        for(uint32_t c = 0; c < cols; c++) {
            if(c) oui_w_raw(w, ",");
            const char *s = lv_table_get_cell_value(t, r, c);
            oui_w_str(w, s ? s : "");
        }
        oui_w_raw(w, "]");
    }
    oui_w_raw(w, "]");
}

/* ------------------------------------------------------------------ */
/* tabs: a container whose children are pages, one shown at a time    */
/* ------------------------------------------------------------------ */

/* Show the selected page only. Runs whenever a page is placed, moved or deleted. */
static void tabs_apply(oui_node_t *n)
{
    uint32_t pages = lv_obj_get_child_count(n->content);
    uint32_t tabs = lv_obj_get_child_count(n->label);
    if(n->variant >= pages && pages) n->variant = (uint8_t)(pages - 1);
    for(uint32_t i = 0; i < pages; i++) {
        lv_obj_t *p = lv_obj_get_child(n->content, (int32_t)i);
        if(i == n->variant) lv_obj_remove_flag(p, LV_OBJ_FLAG_HIDDEN);
        else lv_obj_add_flag(p, LV_OBJ_FLAG_HIDDEN);
    }
    for(uint32_t i = 0; i < tabs; i++) {
        lv_obj_t *b = lv_obj_get_child(n->label, (int32_t)i);
        if(i == n->variant) lv_obj_add_state(b, LV_STATE_CHECKED);
        else lv_obj_remove_state(b, LV_STATE_CHECKED);
    }
}

static void tabs_pages_cb(lv_event_t *e) { tabs_apply(lv_event_get_user_data(e)); }

static void tabs_click_cb(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    n->variant = (uint8_t)lv_obj_get_index(lv_event_get_target(e));
    tabs_apply(n);
}

static void tabs_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = flex_box(parent, LV_FLEX_FLOW_COLUMN, 8);
    if(!o) return;
    n->label = flex_box(o, LV_FLEX_FLOW_ROW_WRAP, 4); /* tab buttons */
    n->content = flex_box(o, LV_FLEX_FLOW_COLUMN, 8);
    lv_obj_add_event_cb(n->content, tabs_pages_cb, LV_EVENT_CHILD_CHANGED, n);
    n->obj = o;
}

static int tabs_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    int32_t i;
    if(strcmp(prop, "titles") == 0) {
        if(nv > oui_cfg(n->ui)->max_options) return OUI_E_VALUE;
        for(int k = 0; k < nv; k++)
            if(!v[k].quoted) return OUI_E_VALUE;
        /* Update the buttons in place: rebuilding them would move the keypad focus away
         * every time a streamed TabItem adds a title. */
        while((int)lv_obj_get_child_count(n->label) > nv) lv_obj_delete(lv_obj_get_child(n->label, -1));
        for(int k = 0; k < nv; k++) {
            lv_obj_t *have = lv_obj_get_child(n->label, k);
            if(have) {
                lv_label_set_text(lv_obj_get_child(have, 0), v[k].s);
                continue;
            }
            lv_obj_t *b = lv_button_create(n->label);
            lv_obj_set_style_pad_hor(b, 10, 0);
            lv_obj_set_style_pad_ver(b, 6, 0);
            lv_obj_set_style_shadow_width(b, 0, 0);
            lv_obj_set_style_bg_opa(b, LV_OPA_TRANSP, 0);
            lv_obj_set_style_border_width(b, 1, 0);
            lv_obj_set_style_border_color(b, muted_color(), 0);
            lv_obj_set_style_text_color(b, muted_color(), 0);
            lv_obj_set_style_bg_opa(b, LV_OPA_COVER, LV_STATE_CHECKED);
            lv_obj_set_style_bg_color(b, lv_palette_darken(LV_PALETTE_BLUE, 1), LV_STATE_CHECKED);
            lv_obj_set_style_border_color(b, lv_palette_darken(LV_PALETTE_BLUE, 1), LV_STATE_CHECKED);
            lv_obj_set_style_text_color(b, lv_color_white(), LV_STATE_CHECKED);
            lv_obj_t *l = new_label(b, &lv_font_montserrat_12);
            lv_label_set_text(l, v[k].s);
            lv_obj_add_event_cb(b, tabs_click_cb, LV_EVENT_CLICKED, n);
            add_to_group(n, b);
        }
        tabs_apply(n);
        return OUI_OK;
    }
    if(strcmp(prop, "selected") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 0 || i > 255) return OUI_E_VALUE;
        n->variant = (uint8_t)i;
        tabs_apply(n);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static int tabs_focusables(oui_node_t *n, lv_obj_t **out, int cap)
{
    int c = 0;
    uint32_t cnt = lv_obj_get_child_count(n->label);
    for(uint32_t i = 0; i < cnt && c < cap; i++) out[c++] = lv_obj_get_child(n->label, (int32_t)i);
    return c;
}

static void tabs_dump(oui_node_t *n, oui_writer_t *w)
{
    oui_w_key(w, "titles");
    oui_w_raw(w, "[");
    uint32_t cnt = lv_obj_get_child_count(n->label);
    for(uint32_t i = 0; i < cnt; i++) {
        if(i) oui_w_raw(w, ",");
        oui_w_str(w, lv_label_get_text(lv_obj_get_child(lv_obj_get_child(n->label, (int32_t)i), 0)));
    }
    oui_w_raw(w, "]");
    w_num(w, "selected", n->variant);
}

/* ------------------------------------------------------------------ */
/* matrix: a grid of lit cells (an LED matrix, a tray or seat map, a   */
/* game board), drawn directly: no LVGL object per cell                */
/* ------------------------------------------------------------------ */

#define MATRIX_MAX 32 /* columns and rows */
#define MATRIX_PAL 9  /* cell values 1..9 index the palette; 0 is off */

typedef struct {
    lv_color_t pal[MATRIX_PAL];
    uint8_t cells[]; /* rows * cols values, row-major */
} matrix_data_t;

static const char *const matrix_shapes[] = {"square", "dot", NULL};
static const lv_palette_t matrix_default_pal[MATRIX_PAL] = {
    LV_PALETTE_AMBER, LV_PALETTE_TEAL, LV_PALETTE_PINK,   LV_PALETTE_LIME, LV_PALETTE_ORANGE,
    LV_PALETTE_CYAN,  LV_PALETTE_PURPLE, LV_PALETTE_RED, LV_PALETTE_GREY};

/* cols in min, rows in max, cell pitch (px) in step, shape in variant, data in opts. */
static matrix_data_t *matrix_data(const oui_node_t *n) { return (matrix_data_t *)(void *)n->opts; }
static int32_t matrix_gap(int32_t cell) { return cell >= 10 ? 2 : 1; }

static void matrix_fit(oui_node_t *n)
{
    int32_t gap = matrix_gap(n->step);
    lv_obj_set_size(n->obj, n->min * n->step - gap, n->max * n->step - gap);
}

static void matrix_draw_cb(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    matrix_data_t *m = matrix_data(n);
    if(!m) return;
    lv_layer_t *layer = lv_event_get_layer(e);
    lv_area_t a;
    lv_obj_get_coords(n->obj, &a);
    int32_t cell = n->step, gap = matrix_gap(cell);
    /* Only the rows the redrawn area touches: a falling piece redraws a few rows. */
    int32_t r0 = (layer->_clip_area.y1 - a.y1) / cell, r1 = (layer->_clip_area.y2 - a.y1) / cell;
    if(r0 < 0) r0 = 0;
    if(r1 >= n->max) r1 = n->max - 1;
    lv_draw_rect_dsc_t d;
    lv_draw_rect_dsc_init(&d);
    d.radius = n->variant ? LV_RADIUS_CIRCLE : (cell >= 10 ? 2 : 0);
    for(int32_t r = r0; r <= r1; r++) {
        for(int32_t c = 0; c < n->min; c++) {
            uint8_t v = m->cells[r * n->min + c];
            d.bg_color = v ? m->pal[v - 1] : lv_palette_main(LV_PALETTE_GREY);
            d.bg_opa = v ? LV_OPA_COVER : LV_OPA_20; /* unlit cells stay faintly visible, as on a panel */
            lv_area_t q = {a.x1 + c * cell, a.y1 + r * cell, a.x1 + c * cell + cell - gap - 1,
                           a.y1 + r * cell + cell - gap - 1};
            lv_draw_rect(layer, &d, &q);
        }
    }
}

/* New dimensions; the cells both sizes share are kept (the gateway resends only rows that changed). */
static int matrix_resize(oui_node_t *n, int32_t cols, int32_t rows)
{
    matrix_data_t *old = matrix_data(n);
    matrix_data_t *m = lv_malloc(sizeof(matrix_data_t) + (size_t)(cols * rows));
    if(!m) return OUI_E_MEMORY;
    memset(m->cells, 0, (size_t)(cols * rows));
    for(int i = 0; i < MATRIX_PAL; i++) m->pal[i] = old ? old->pal[i] : lv_palette_main(matrix_default_pal[i]);
    if(old) {
        for(int32_t r = 0; r < rows && r < n->max; r++)
            for(int32_t c = 0; c < cols && c < n->min; c++) m->cells[r * cols + c] = old->cells[r * n->min + c];
        lv_free(old);
    }
    n->opts = (char *)(void *)m;
    n->min = cols;
    n->max = rows;
    matrix_fit(n);
    lv_obj_invalidate(n->obj);
    return OUI_OK;
}

static void matrix_create(oui_node_t *n, lv_obj_t *parent)
{
    lv_obj_t *o = lv_obj_create(parent);
    if(!o) return;
    plain(o);
    lv_obj_add_event_cb(o, matrix_draw_cb, LV_EVENT_DRAW_MAIN, n);
    n->obj = o;
    n->step = 12;
    if(matrix_resize(n, 8, 8) != OUI_OK) { /* the core reports OUI_E_MEMORY for a node without obj */
        lv_obj_delete(o);
        n->obj = NULL;
    }
}

static int matrix_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    matrix_data_t *m = matrix_data(n);
    int32_t i;
    if(strcmp(prop, "cols") == 0 || strcmp(prop, "rows") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 1 || i > MATRIX_MAX) return OUI_E_VALUE;
        return prop[0] == 'c' ? matrix_resize(n, i, n->max) : matrix_resize(n, n->min, i);
    }
    if(!m) return OUI_E_MEMORY; /* creation could not allocate the cells */
    if(strcmp(prop, "cell") == 0) {
        if(nv != 1 || !oui_tok_int(v, &i) || i < 4 || i > 48) return OUI_E_VALUE;
        n->step = i;
        matrix_fit(n);
        lv_obj_invalidate(n->obj);
        return OUI_OK;
    }
    if(strcmp(prop, "shape") == 0) {
        int s = nv == 1 ? word_index(v, matrix_shapes) : -1;
        if(s < 0) return OUI_E_VALUE;
        n->variant = (uint8_t)s;
        lv_obj_invalidate(n->obj);
        return OUI_OK;
    }
    if(strcmp(prop, "pal") == 0) { /* colors for values 1..9; missing entries take the defaults */
        lv_color_t c[MATRIX_PAL];
        if(nv > MATRIX_PAL) return OUI_E_VALUE;
        for(int k = 0; k < MATRIX_PAL; k++) c[k] = lv_palette_main(matrix_default_pal[k]);
        for(int k = 0; k < nv; k++)
            if(!color_by_name(v[k].s, &c[k])) return OUI_E_VALUE;
        memcpy(m->pal, c, sizeof c);
        lv_obj_invalidate(n->obj);
        return OUI_OK;
    }
    if(prop[0] == 'r' && prop[1] >= '0' && prop[1] <= '9') { /* r0..r31: one row, a digit per cell */
        int32_t r = 0;
        const char *d = prop + 1;
        for(; *d >= '0' && *d <= '9' && r < MATRIX_MAX; d++) r = r * 10 + (*d - '0');
        if(*d || r >= MATRIX_MAX || (prop[1] == '0' && prop[2])) return OUI_E_PROP;
        if(r >= n->max || nv != 1 || !v->quoted || v->len > n->min) return OUI_E_VALUE;
        uint8_t row[MATRIX_MAX];
        for(int32_t c = 0; c < n->min; c++) { /* '0', '.' or ' ' is off; a short row is padded with off */
            char ch = c < v->len ? v->s[c] : '0';
            if(ch == '.' || ch == ' ') ch = '0';
            if(ch < '0' || ch > '9') return OUI_E_VALUE;
            row[c] = (uint8_t)(ch - '0');
        }
        memcpy(&m->cells[r * n->min], row, (size_t)n->min);
        lv_area_t a;
        lv_obj_get_coords(n->obj, &a);
        a.y1 += r * n->step;
        a.y2 = a.y1 + n->step - 1;
        lv_obj_invalidate_area(n->obj, &a);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

static void matrix_dump(oui_node_t *n, oui_writer_t *w)
{
    matrix_data_t *m = matrix_data(n);
    w_num(w, "cols", n->min);
    w_num(w, "cell", n->step);
    if(n->variant) w_text(w, "shape", matrix_shapes[n->variant]);
    oui_w_key(w, "cells");
    oui_w_raw(w, "[");
    for(int32_t r = 0; m && r < n->max; r++) {
        char row[MATRIX_MAX + 1];
        for(int32_t c = 0; c < n->min; c++) row[c] = m->cells[r * n->min + c] ? (char)('0' + m->cells[r * n->min + c]) : '.';
        row[n->min] = '\0';
        if(r) oui_w_raw(w, ",");
        oui_w_str(w, row);
    }
    oui_w_raw(w, "]");
}

static void opts_release(oui_node_t *n)
{
    lv_free(n->opts);
    n->opts = NULL;
}

/* ------------------------------------------------------------------ */
/* pad: a direction pad (jog a camera head or an axis, steer a game).  */
/* Every press reports its direction as the value, then a click: the   */
/* program binds the value and runs an action.                         */
/* ------------------------------------------------------------------ */

#define PAD_CENTER_MAX 16

typedef struct {
    const char *map[12]; /* the button matrix keeps a pointer to its map */
    char center[PAD_CENTER_MAX];
} pad_data_t;

static const char *const pad_words[] = {"", "up", "down", "left", "right", "ok", NULL};
/* Button ids in the 3x3 map (the corners are hidden) and the direction each one sends. */
static const uint8_t pad_dir_of_button[9] = {0, 1, 0, 3, 5, 4, 0, 2, 0};
#define PAD_CENTER_BUTTON 4

static pad_data_t *pad_data(const oui_node_t *n) { return (pad_data_t *)(void *)n->opts; }

static void pad_press(oui_node_t *n, uint8_t dir)
{
    if(!dir || (n->flags & OUI_N_DISABLED)) return;
    n->variant = dir;
    oui_mark_change(n);
    oui_emit_click(n); /* sends the direction first */
}

/* Arrow keys (and an encoder turned in edit mode) press a direction at once, instead of
 * moving the button matrix's selection; Enter and an encoder push press the centre. */
static void pad_key_cb(lv_event_t *e)
{
    oui_node_t *n = lv_event_get_user_data(e);
    uint32_t k = lv_event_get_key(e);
    uint8_t dir = k == LV_KEY_UP ? 1 : k == LV_KEY_DOWN ? 2 : k == LV_KEY_LEFT ? 3 : k == LV_KEY_RIGHT ? 4 : 0;
    if(!dir) return;
    lv_event_stop_processing(e);
    pad_press(n, dir);
}

static void pad_value_cb(lv_event_t *e)
{
    const uint32_t *id = lv_event_get_param(e);
    if(id && *id < 9) pad_press(lv_event_get_user_data(e), pad_dir_of_button[*id]);
}

static void pad_center_cb(lv_event_t *e)
{
    lv_buttonmatrix_set_selected_button(lv_event_get_target(e), PAD_CENTER_BUTTON);
}

static void pad_create(oui_node_t *n, lv_obj_t *parent)
{
    static const char *const map[12] = {" ", LV_SYMBOL_UP,   " ",  "\n", LV_SYMBOL_LEFT, "", LV_SYMBOL_RIGHT,
                                        "\n", " ", LV_SYMBOL_DOWN, " ", ""};
    lv_obj_t *b = lv_buttonmatrix_create(parent);
    if(!b) return;
    pad_data_t *p = lv_malloc(sizeof(pad_data_t));
    if(!p) { /* the core reports OUI_E_MEMORY for a node without obj */
        lv_obj_delete(b);
        return;
    }
    memcpy(p->map, map, sizeof map);
    lv_strlcpy(p->center, "OK", sizeof p->center);
    p->map[5] = p->center;
    n->opts = (char *)(void *)p;
    lv_buttonmatrix_set_map(b, p->map);
    for(uint32_t i = 0; i < 9; i += 2)
        if(i != PAD_CENTER_BUTTON) lv_buttonmatrix_set_button_ctrl(b, i, LV_BUTTONMATRIX_CTRL_HIDDEN);
    /* Holding an arrow repeats it; the centre fires once per press. */
    lv_buttonmatrix_set_button_ctrl(b, PAD_CENTER_BUTTON, LV_BUTTONMATRIX_CTRL_NO_REPEAT);
    lv_buttonmatrix_set_selected_button(b, PAD_CENTER_BUTTON);
    lv_obj_set_size(b, 132, 132);
    lv_obj_set_style_pad_all(b, 4, 0);
    lv_obj_set_style_pad_gap(b, 4, 0);
    lv_obj_add_event_cb(b, pad_key_cb, (lv_event_code_t)(LV_EVENT_KEY | LV_EVENT_PREPROCESS), n);
    lv_obj_add_event_cb(b, pad_value_cb, LV_EVENT_VALUE_CHANGED, n);
    lv_obj_add_event_cb(b, pad_center_cb, LV_EVENT_FOCUSED, NULL);
    lv_obj_add_event_cb(b, pad_center_cb, LV_EVENT_RELEASED, NULL);
    n->obj = n->focus = b;
}

static int pad_set(oui_node_t *n, const char *prop, oui_tok_t *v, int nv)
{
    pad_data_t *p = pad_data(n);
    if(!p || !n->focus) return OUI_E_MEMORY;
    if(strcmp(prop, "center") == 0) { /* the centre button's label */
        if(nv != 1 || !v->quoted || v->len >= PAD_CENTER_MAX) return OUI_E_VALUE;
        memcpy(p->center, v->s, (size_t)v->len + 1);
        lv_buttonmatrix_set_map(n->focus, p->map);
        lv_buttonmatrix_set_selected_button(n->focus, PAD_CENTER_BUTTON);
        return OUI_OK;
    }
    return OUI_E_PROP;
}

/* The program's copy of the last direction. Text other than a direction (a program's own
 * "none" or "idle") means no direction: the value only reports presses. */
static int pad_value(oui_node_t *n, const oui_tok_t *v)
{
    n->variant = 0;
    for(uint8_t i = 1; pad_words[i]; i++)
        if(strcmp(v->s, pad_words[i]) == 0) n->variant = i;
    return OUI_OK;
}

static void pad_read(oui_node_t *n, oui_event_t *ev)
{
    ev->is_text = true;
    ev->text = pad_words[n->variant < 6 ? n->variant : 0];
}

static void pad_dump(oui_node_t *n, oui_writer_t *w)
{
    pad_data_t *p = pad_data(n);
    w_text(w, "center", p ? p->center : "");
    w_text(w, "value", pad_words[n->variant < 6 ? n->variant : 0]);
}

/* ------------------------------------------------------------------ */
/* Kind table                                                          */
/* ------------------------------------------------------------------ */

#define FILL OUI_KIND_FILL
#define VALUE OUI_KIND_VALUE
#define TEXTV (OUI_KIND_VALUE | OUI_KIND_TEXT)

const oui_kind_t oui_kinds[] = {
    {"box", OUI_KIND_CONTAINER | FILL, box_create, box_set, NULL, NULL, box_dump, NULL, NULL},
    {"text", FILL, text_create, text_set, NULL, NULL, text_dump, NULL, NULL},
    {"button", FILL, button_create, button_set, NULL, NULL, button_dump, one_focus, NULL},
    {"slider", FILL | VALUE, slider_create, numeric_set, numeric_value, numeric_read, numeric_dump, one_focus, NULL},
    {"knob", VALUE, knob_create, numeric_set, numeric_value, numeric_read, numeric_dump, one_focus, NULL},
    {"switch", FILL | VALUE, switch_create, toggle_set, toggle_value, toggle_read, toggle_dump, one_focus, NULL},
    {"check", VALUE, check_create, toggle_set, toggle_value, toggle_read, toggle_dump, one_focus, NULL},
    {"input", FILL | TEXTV, input_create, input_set, input_value, input_read, input_dump, one_focus, NULL},
    {"select", FILL | TEXTV, select_create, select_set, select_value, choice_read, select_dump, one_focus,
     choice_release},
    {"list", FILL | TEXTV, list_create, list_set, list_value, choice_read, list_dump, list_focusables,
     choice_release},
    {"progress", FILL, progress_create, progress_set, NULL, NULL, progress_dump, NULL, NULL},
    {"led", 0, led_create, led_set, NULL, NULL, led_dump, NULL, NULL},
    {"spinner", 0, spinner_create, label_only_set, NULL, NULL, label_only_dump, NULL, NULL},
    {"metric", FILL, metric_create, metric_set, NULL, NULL, metric_dump, NULL, NULL},
    {"diag", FILL, diag_create, diag_set, NULL, NULL, diag_dump, NULL, NULL},
    {"divider", FILL, divider_create, no_props, NULL, NULL, NULL, NULL, NULL},
    {"chart", FILL, chart_create, chart_set, NULL, NULL, chart_dump, NULL, NULL},
    {"pie", FILL, pie_create, pie_set, NULL, NULL, pie_dump, NULL, NULL},
    {"table", FILL, table_create, table_set, NULL, NULL, table_dump, NULL, NULL},
    {"tabs", OUI_KIND_CONTAINER | FILL, tabs_create, tabs_set, NULL, NULL, tabs_dump, tabs_focusables, NULL},
    {"matrix", OUI_KIND_FIXED, matrix_create, matrix_set, NULL, NULL, matrix_dump, NULL, opts_release},
    {"pad", OUI_KIND_FIXED | TEXTV, pad_create, pad_set, pad_value, pad_read, pad_dump, one_focus, opts_release},
};

const int oui_kind_count = (int)(sizeof(oui_kinds) / sizeof(oui_kinds[0]));

int oui_kind_find(const char *name)
{
    for(int i = 0; i < oui_kind_count; i++)
        if(strcmp(oui_kinds[i].name, name) == 0) return i;
    return -1;
}
