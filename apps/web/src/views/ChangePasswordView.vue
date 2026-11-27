<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api, markPasswordChanged, session } from '../api';

const router = useRouter();
const form = reactive({ currentPassword: '', newPassword: '', confirmPassword: '' });
const saving = ref(false);
const error = ref('');
const forced = computed(() => Boolean(session.user?.mustChangePassword));

async function save() {
  error.value = '';
  if (form.newPassword !== form.confirmPassword) {
    error.value = '两次输入的新密码不一致';
    return;
  }
  if (!/[A-Za-z]/.test(form.newPassword) || !/\d/.test(form.newPassword)) {
    error.value = '新密码至少应同时包含字母和数字';
    return;
  }
  saving.value = true;
  try {
    const result = await api<{ message: string; accessToken: string }>('/auth/password', {
      method: 'PATCH',
      body: JSON.stringify({ currentPassword: form.currentPassword, newPassword: form.newPassword }),
    });
    markPasswordChanged(result.accessToken);
    await router.push('/');
  } catch (reason) {
    error.value = reason instanceof Error ? reason.message : '密码修改失败';
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <section class="page-heading-row">
    <div><p class="eyebrow">账号安全</p><h2>{{ forced ? '首次登录，请设置新密码' : '修改登录密码' }}</h2><p>密码只保存为不可逆摘要，管理员和其他队员都无法查看原密码。</p></div>
  </section>
  <section class="panel password-panel">
    <div v-if="forced" class="security-notice"><span>安全</span><div><strong>当前账号仍在使用初始密码</strong><p>完成修改后才能继续进入其他功能。</p></div></div>
    <form class="password-form" @submit.prevent="save">
      <label class="field-label"><span>当前密码</span><input v-model="form.currentPassword" type="password" autocomplete="current-password" required /></label>
      <label class="field-label"><span>新密码</span><input v-model="form.newPassword" type="password" autocomplete="new-password" minlength="8" required /></label>
      <label class="field-label"><span>再次输入新密码</span><input v-model="form.confirmPassword" type="password" autocomplete="new-password" minlength="8" required /></label>
      <div class="form-note">必须至少 8 位并同时包含字母和数字，不能使用常见弱密码或包含完整账号 / 学号；建议再加入符号，且不要与其他网站共用密码。</div>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <button class="primary-button" type="submit" :disabled="saving">{{ saving ? '正在更新…' : '保存新密码' }}</button>
    </form>
  </section>
</template>
