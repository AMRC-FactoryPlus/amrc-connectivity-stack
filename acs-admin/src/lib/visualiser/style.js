/*
 * ACS Admin
 * Visualiser: colours and font, in a light and a dark theme. The dark
 * theme is acs-visualiser's own. Vis reads Style on every frame, so
 * set_theme changes the drawing at once.
 * Copyright 2026 University of Sheffield AMRC
 */

const Themes = {
    dark: {
        background:     "rgb(24,27,31)",
        circles:        "rgb(0, 159, 227)",
        offline:        "rgb(200, 200, 200)",
        lines:          "rgb(0, 159, 227)",
        packet:         "rgb(244,215,241)",
        DATA:           "rgb(227,155,220)",
        BIRTH:          "rgb(39,166,36)",
        DEATH:          "rgb(242,75,91)",
        CMD:            "rgb(250,218,43)",
        text:           "rgb(220, 220, 220)",
        too_many:       "rgb(227,155,220)",
        too_many_text:  "rgb(0, 0, 0)",
    },
    /* Slate ink on white, as the rest of the Admin. The packet colours
     * are darker than the dark theme's so they show on white. */
    light: {
        background:     "rgb(255, 255, 255)",
        circles:        "rgb(2, 132, 199)",
        offline:        "rgb(148, 163, 184)",
        lines:          "rgb(2, 132, 199)",
        packet:         "rgb(192, 38, 211)",
        DATA:           "rgb(192, 38, 211)",
        BIRTH:          "rgb(22, 163, 74)",
        DEATH:          "rgb(220, 38, 38)",
        CMD:            "rgb(202, 138, 4)",
        text:           "rgb(15, 23, 42)",
        too_many:       "rgb(192, 38, 211)",
        too_many_text:  "rgb(255, 255, 255)",
    },
};

const Style = {
    ...Themes.dark,
    theme:          "dark",
    font:           "ui-sans-serif, system-ui, sans-serif",
};

export function set_theme (name) {
    Object.assign(Style, Themes[name] ?? Themes.dark, { theme: name in Themes ? name : "dark" });
}

export default Style;
