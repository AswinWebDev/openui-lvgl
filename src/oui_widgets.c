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
};

const int oui_kind_count = (int)(sizeof(oui_kinds) / sizeof(oui_kinds[0]));

int oui_kind_find(const char *name)
{
    for(int i = 0; i < oui_kind_count; i++)
        if(strcmp(oui_kinds[i].name, name) == 0) return i;
    return -1;
}
