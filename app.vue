<template>
  <!-- Vercel Web Analytics: cookieless page counts, as on martin-sivak.com.
       Only the page path is sent: the address after # (open file names) and
       ?url= (links being viewed) are stripped first. -->
  <Analytics :before-send="stripPrivate" />
  <NuxtPage />
</template>

<script setup lang="ts">
import { Analytics } from "@vercel/analytics/nuxt";

function stripPrivate<T extends { url: string }>(event: T): T {
  const u = new URL(event.url);
  return { ...event, url: u.origin + u.pathname };
}
</script>
