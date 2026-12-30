<script lang="ts">
  import Dialogs from './dialogs/Dialogs.svelte'
  import { signOut } from './lib/actions'
  import { signIn } from './lib/api'
  import { home } from './lib/home.svelte'
  import { router } from './lib/router.svelte'
  import Icon from './lib/ui/Icon.svelte'
  import Menu from './lib/ui/Menu.svelte'
  import Notices from './lib/ui/Notices.svelte'
  import AccountScreen from './screens/AccountScreen.svelte'
  import ConsentScreen from './screens/ConsentScreen.svelte'
  import HomeScreen from './screens/HomeScreen.svelte'
  import Middle from './screens/Middle.svelte'

  const route = $derived(router.path.split('/'))
  const id = $derived(route[1] === 'accounts' && route.length === 3 ? (route[2] ?? '') : '')
  const isReady = $derived(home.person && home.isLoaded && home.services.length > 0)

  void home.start()
</script>

<header>
  <a class="brand" href="/"><img src="/icon.svg" alt="" width="22" height="22" />MCP router</a>
  {#if home.person}
    <Menu
      label="Signed in as {home.person.name}"
      class="person"
      items={[{ label: 'Sign out', icon: 'sign_out', run: () => void signOut() }]}
    >
      <span class="value">{home.person.name}</span><Icon name="down" />
    </Menu>
  {/if}
</header>

<main>
  {#if home.error}
    <Middle title="The router did not open">
      <p class="bad" role="alert">{home.error}</p>
      <button type="button" class="button main" onclick={home.start}>Try again</button>
    </Middle>
  {:else if home.person === null}
    <Middle title="Sign in to MCP router" isCentred>
      <button type="button" class="button main sign-in" onclick={signIn}>Sign in</button>
    </Middle>
  {:else if isReady && router.path === '/oauth/authorize'}
    <ConsentScreen />
  {:else if isReady && router.path === '/'}
    <HomeScreen />
  {:else if isReady && id && home.account(id)}
    {#key id}<AccountScreen {id} />{/key}
  {:else if isReady}
    <Middle title="This page does not exist" isCentred>
      <a class="button" href="/">Go to your accounts</a>
    </Middle>
  {/if}
</main>

{#if home.person}<Dialogs />{/if}
<Notices />

<style>
  :global(#app) {
    display: flex;
    flex-direction: column;
  }

  header {
    flex: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    height: 56px;
    padding: 0 16px 0 20px;
  }

  .brand {
    flex: none;
    display: flex;
    align-items: center;
    gap: 9px;
    font-size: 15px;
    font-weight: 650;
    border-radius: 6px;
  }

  header :global(.person) {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-width: 0;
    height: 32px;
    padding: 0 9px;
    border-radius: 8px;
  }

  header :global(.person:hover),
  header :global(.person[aria-expanded='true']) {
    background: var(--hover);
  }

  header :global(.person svg) {
    color: var(--mut);
  }

  main {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  .sign-in {
    height: 38px;
    padding: 0 20px;
  }
</style>
