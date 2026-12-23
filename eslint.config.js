import antfu from '@antfu/eslint-config'

export default antfu(
  {
    type: 'app',

    stylistic: {
      indent: 2,
      quotes: 'single',
    },

    typescript: true,
    vue: true,
  },
  {
    rules: {
      'style/max-statements-per-line': ['error', { max: 2 }],
      /*
       * A component a template uses but never imports compiles, typechecks and renders as an inert
       * custom element. The router's two are registered by the plugin, not imported.
       */
      'vue/no-undef-components': ['error', { ignorePatterns: ['^Router(Link|View)$'] }],
    },
  },
)
