<!--
  - Copyright (c) University of Sheffield AMRC 2025.
  -->

<template>
  <Card class="mx-auto max-w-sm transition-all duration-300 hover:ring ring-offset-2 ring-offset-gray-100 dark:ring-offset-slate-800 ring-gray-400 dark:ring-slate-600 !ring-opacity-30">
    <CardHeader>
      <CardTitle class="text-2xl">
        Welcome to ACS!
      </CardTitle>
      <CardDescription v-if="oidc">
        Sign in with your Factory+ account
      </CardDescription>
      <CardDescription v-else>
        Enter your details below to login to your account
      </CardDescription>
    </CardHeader>
    <CardContent v-if="oidc">
      <div class="grid gap-4">
        <p v-if="s.sign_in_error" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ s.sign_in_error }}</p>
        <div class="flex items-center gap-3">
          <Checkbox id="verbose" v-model="verbose" />
          <label for="verbose" class="text-sm font-medium cursor-pointer">Verbose logging</label>
        </div>
        <Button :disabled="loggingIn" @click="sign_in" type="submit" class="w-full">
          <div v-if="!loggingIn">Sign in</div>
          <div v-else class="flex items-center justify-center">
            <i class="fa-solid fa-circle-notch animate-spin"></i>
          </div>
        </Button>
      </div>
    </CardContent>
    <CardContent v-else>
      <div class="grid gap-4">
        <div class="grid gap-2">
          <Label for="username">Username</Label>
          <Input
              autofocus
              id="username"
              type="text"
              placeholder="e.g. jane.smith"
              required
              v-model="username"
              @keydown.enter="login"
          />
        </div>
        <div class="grid gap-2">
          <div class="flex items-center">
            <Label for="password">Password</Label>
          </div>
          <Input @keydown.enter="login" v-model="password" id="password" type="password" required/>
        </div>
        <div class="grid gap-2">
          <div class="flex items-center gap-3">
            <Checkbox id="verbose" v-model="verbose" />
            <label for="verbose" class="text-sm font-medium cursor-pointer">Verbose logging</label>
          </div>
        </div>
        <Button :disabled="buttonDisabled" @click="login" type="submit" class="w-full">
          <div v-if="!loggingIn">Login</div>
          <div v-else class="flex items-center justify-center">
            <i class="fa-solid fa-circle-notch animate-spin"></i>
          </div>
        </Button>
      </div>
    </CardContent>
  </Card>
</template>

<script>
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { useServiceClientStore } from '@/store/serviceClientStore.js'
import { oidc_session } from '@/lib/oidc.js'
import { save_login } from '@/lib/saved-login.js'
import {toast} from "vue-sonner";

export default {

  name: 'LoginDialog',

  components: {
    Button,
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
    Checkbox,
    Input,
    Label,
  },

  setup () {
    return {
      s: useServiceClientStore(),
      oidc: oidc_session(),
    }
  },

  computed: {
    buttonDisabled () {
      return !this.username || !this.password || this.loggingIn
    },

    directory () {
      return import.meta.env.SCHEME + '://directory.' + import.meta.env.BASEURL
    },
  },

  methods: {
    // With Keycloak: keep the Verbose setting for this tab, then go to
    // Keycloak, which comes back to the Admin signed in.
    async sign_in () {
      this.loggingIn = true
      save_login({ verbose: this.verbose ? "ALL" : (import.meta.env.VERBOSE ?? "") })
      await this.oidc.start_sign_in("/")
    },

    async login () {
      this.loggingIn = true
      try{
        await this.s.login({
        directory_url: this.directory,
        username: this.username,
        password: this.password,
        browser: true,
        verbose: this.verbose ? "ALL" : (import.meta.env.VERBOSE ?? ""),
      })
        this.$router.push("/");
      }catch(e){
        toast.error(`Login Failed`)
      }

      this.loggingIn = false
    },
  },

  data () {
    return {
      loggingIn: false,
      username: null,
      password: null,
      verbose: false,
    }
  },
}
</script>
