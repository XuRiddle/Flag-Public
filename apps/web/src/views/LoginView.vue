<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import ThemeArtwork from '../components/ThemeArtwork.vue';
import { IconFlag, IconPalette } from '@tabler/icons-vue';
import { api, currentUiTheme, login } from '../api';
import ColorModeSwitch from '../components/ColorModeSwitch.vue';
import { DEFAULT_LOGIN_APPEARANCE, parseLoginAppearance, type LoginAppearanceSettings } from '../login-appearance';

const router = useRouter();
const username = ref('');
const password = ref('');
const loading = ref(false);
const error = ref('');
const loginTheme = computed(currentUiTheme);
const loginAppearance = ref<LoginAppearanceSettings>({ ...DEFAULT_LOGIN_APPEARANCE });
const artworkReady = ref(false);
const isCrimsonTrio = computed(() => artworkReady.value && loginAppearance.value.crimsonStyle === 'trio-reveal');
const appearanceRequest = new AbortController();
let disposed = false;
let appearanceTimeout: ReturnType<typeof setTimeout> | undefined;

onMounted(async () => {
  // The form remains usable while decorative site settings are being read.
  appearanceTimeout = setTimeout(() => appearanceRequest.abort(), 2500);
  try {
    const result = await api<unknown>('/public/login-appearance', { signal: appearanceRequest.signal, cache: 'no-store' });
    const parsed = parseLoginAppearance(result);
    if (!disposed && parsed) loginAppearance.value = parsed;
  } catch {
    // An older or temporarily unreachable API must not block signing in.
  } finally {
    clearTimeout(appearanceTimeout);
    if (!disposed) artworkReady.value = true;
  }
});
onBeforeUnmount(() => {
  disposed = true;
  clearTimeout(appearanceTimeout);
  appearanceRequest.abort();
});
const showDemoAccounts = import.meta.env.VITE_ENABLE_DEMO_ACCOUNTS === 'true' || import.meta.env.DEV;

const accounts = showDemoAccounts ? [
  { username: 'reserve001', label: '预备役队员001' },
  { username: 'captain001', label: '分队长001' },
  { username: 'saber001', label: '刀手001' },
  { username: 'logistics001', label: '后勤组队员001' },
  { username: 'logisticslead001', label: '后勤组组长001' },
  { username: 'publicity001', label: '活动宣教组队员001' },
  { username: 'visitor001', label: '参观者001' },
  { username: 'command001', label: '主席团001' },
  { username: 'developer001', label: '平台开发者001' },
] : [];

async function submit() {
  loading.value = true;
  error.value = '';
  try {
    const account = accounts.find((item) => item.label === username.value.trim());
    const result = await login(account?.username ?? username.value.trim(), password.value);
    await router.push(result.mustChangePassword ? '/change-password' : '/');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '登录失败';
  } finally {
    loading.value = false;
  }
}

function useAccount(account: string) {
  username.value = accounts.find((item) => item.username === account)?.label ?? account;
  password.value = 'DemoOnly-1234';
}
</script>

<template>
  <main class="login-page">
    <section v-if="loginTheme !== 'minimal'" class="login-story" aria-label="国旗护卫队视觉展示">
      <div class="login-visual" :class="[loginTheme === 'crimson-documentary' ? 'login-visual-crimson' : 'login-visual-formation', { 'login-visual-crimson-trio': loginTheme === 'crimson-documentary' && isCrimsonTrio }]">
        <template v-if="loginTheme === 'dawn-formation'">
          <ThemeArtwork pattern="dawn" :animate="false" class="formation-login-artwork" />
          <span class="login-artwork-shade formation-photo-shade" aria-hidden="true"></span>
        </template>
        <ThemeArtwork pattern="ribbon-orbit" class="ribbon-login-artwork" v-if="loginTheme === 'crimson-documentary' && artworkReady && !isCrimsonTrio" />
        <div class="login-brand">
          <IconFlag class="brand-mark large" aria-hidden="true" />
          <span><strong>队务平台</strong><small>国旗护卫队管理平台</small></span>
        </div>
        <div v-show="loginTheme !== 'crimson-documentary' || artworkReady" class="login-intro-copy">
          <div>
            <p class="eyebrow">队务平台 · 日常队务</p>
            <h1>国旗护卫队<br />日常管理平台</h1>
            <p class="login-intro-description">训练考勤、请假审批、物资借还与队员资料，统一办理与记录。</p>
          </div>
          <ul class="login-feature-list" aria-label="平台主要功能">
            <li><span aria-hidden="true">01</span><div><strong>训练与请假</strong><small>训练安排 · 出勤记录 · 请假审批</small></div></li>
            <li><span aria-hidden="true">02</span><div><strong>志愿与统计</strong><small>计分维护 · 学期统计 · 资料导出</small></div></li>
            <li><span aria-hidden="true">03</span><div><strong>物资与队员</strong><small>库存借还 · 队员资料 · 组织管理</small></div></li>
          </ul>
        </div>
        <div v-if="loginTheme === 'crimson-documentary' && isCrimsonTrio" class="login-crimson-frame" aria-hidden="true">
          <ThemeArtwork pattern="trio-reveal" class="crimson-login-artwork" />
        </div>
      </div>
    </section>

    <section class="login-panel">
      <div class="login-appearance-bar"><ColorModeSwitch /></div>
      <form class="login-card" @submit.prevent="submit">
        <div v-if="loginTheme === 'minimal'" class="minimal-login-brand"><IconFlag aria-hidden="true" /><strong>队务平台<span>国旗护卫队管理平台</span></strong></div>
        <div class="login-heading">
          <p class="eyebrow">欢迎归队</p>
          <h2>登录队务平台</h2>
          <p>使用队员账号登录；新队员可先提交注册申请。</p>
        </div>

        <label class="field-label">
          <span>账号</span>
          <input v-model="username" autocomplete="username" placeholder="请输入队员账号" />
        </label>
        <label class="field-label">
          <span>密码</span>
          <input v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" />
        </label>

        <p v-if="error" class="form-error" role="alert">{{ error }}</p>
        <button class="primary-button login-button" type="submit" :disabled="loading">
          {{ loading ? '正在验证…' : '进入平台' }}
        </button>

        <nav class="registration-login-links" aria-label="队员注册入口">
          <RouterLink to="/register">新队员申请注册</RouterLink>
          <RouterLink to="/register?mode=status">查询／修改申请</RouterLink>
        </nav>
        <div v-if="showDemoAccounts" class="test-accounts">
          <span>快速选择测试身份</span>
          <div>
            <button v-for="account in accounts" :key="account.username" type="button" @click="useAccount(account.username)">
              {{ account.label }}
            </button>
          </div>
          <small>所有测试账号初始密码：DemoOnly-1234</small>
        </div>
        <div class="login-theme-memory"><IconPalette :size="16" :stroke-width="1.7" aria-hidden="true" /><span>登录后可在“个人设置”中切换皮肤，系统会记住每个账号的选择。</span></div>
      </form>
    </section>
  </main>
</template>

<style scoped>
.login-panel { z-index: 1; }
.registration-login-links { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 14px; padding: 20px 0 4px; font-size: 13px; color: var(--red-700); }
.registration-login-links a { text-decoration: underline; text-underline-offset: 4px; }
</style>
