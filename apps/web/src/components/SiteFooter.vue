<script setup lang="ts">
import ChristmasTrim from './ChristmasTrim.vue';
import { christmasDecor } from '../christmas-decor';
</script>

<template>
  <footer class="site-footer">
    <ChristmasTrim v-if="christmasDecor.footerEnabled" edge="footer" :scale="christmasDecor.trimScale" :lights="christmasDecor.lightsEnabled" />
    感谢国旗队每一位队员的辛勤付出。
  </footer>
</template>

<style scoped>
.site-footer {
  display: grid;
  justify-items: center;
  padding: 6px 16px calc(6px + env(safe-area-inset-bottom, 0px));
  color: var(--muted);
  font-size: 12px;
  line-height: 1.5;
  text-align: center;
}
</style>
