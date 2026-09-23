import dayjs from 'dayjs'
import LocalizedFormat from 'dayjs/plugin/localizedFormat.js'
import FloatingVue from 'floating-vue'

export default defineNuxtPlugin(({ vueApp }) => {
  dayjs.extend(LocalizedFormat)
  vueApp.use(FloatingVue)
})
