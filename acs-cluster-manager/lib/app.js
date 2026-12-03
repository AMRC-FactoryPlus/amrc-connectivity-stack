/*
 * Factory+ / AMRC Connectivity Stack (ACS) Edge Deployment operator
 * App startup
 * Copyright 2023 AMRC
 */

import { RxClient }     from "@amrc-factoryplus/rx-client";
import { WebAPI }       from "@amrc-factoryplus/service-api";      

import { Clusters }     from "./clusters.js";
import { Enrolment }    from "./enrol.js";
import { GIT_VERSION }  from "./git-version.js";
import { EdgeDeploy }   from "./edge-deploy.js";
import { PlatformSteps } from "./platform-steps.js";
import { KubeReader, ReleaseCheck } from "./release-check.js";
import { Edge }         from "./uuids.js";

/* The central cluster's API, when we run inside it. */
function kube_reader (fplus) {
    try {
        return new KubeReader();
    }
    catch (e) {
        fplus.debug.bound("release")("Can't read the central cluster: %s", e);
        return null;
    }
}

export class App {
    constructor (env) {
        const fplus = this.fplus = new RxClient({
            env,
            permission_group:   Edge.Perm.All,
            git_checkouts:      env.GIT_CHECKOUTS_DIR,
            git_email:          env.GIT_EMAIL,
            git_timeout:        env.GIT_TIMEOUT_MS,
        });

        const enrolment = new Enrolment({
            fplus,
            realm:      env.REALM,
            keytab:     env.CLIENT_KEYTAB,
            principal:  `sv1clustermanager@${env.REALM}`,
        });

        const clusters = this.clusters = new Clusters({
            fplus, enrolment,
            krbkeys:            env.KRBKEYS_IMAGE,
            realm:              env.REALM,
            external_domain:    env.EXTERNAL_DOMAIN,
            org_prefix:         env.ORGANISATION_PREFIX,
        });

        const steps = this.steps = new PlatformSteps({
            fplus, clusters,
            registries:     JSON.parse(env.PLATFORM_REGISTRIES || "{}"),
        });
        clusters.platform = steps;

        this.release = new ReleaseCheck({
            fplus,
            kube:           kube_reader(fplus),
            running:        env.ACS_VERSION,
            release:        { name: env.ACS_RELEASE, namespace: env.ACS_NAMESPACE },
            releases_url:   env.ACS_RELEASES_URL,
        });

        this.edge = new EdgeDeploy({
            fplus, clusters, enrolment,
            steps,
            release:        this.release,
            realm:          env.REALM,
            http_url:       env.HTTP_API_URL,
            external_url:   env.EXTERNAL_URL,
        });

        this.api = new WebAPI({
            http_port:  env.PORT,
            realm:      env.REALM,
            hostname:   env.HOSTNAME,
            keytab:     env.SERVER_KEYTAB,
            debug:      fplus.debug,

            ping: {
                service:    Edge.Service.EdgeDeployment,
                version:    "0.0.1",
                software:   {
                    vendor:         "AMRC",
                    application:    "acs-cluster-manager",
                    revision:       GIT_VERSION,
                },
            },
            routes: app => {
                app.use("/v1", this.edge.routes);
            },
            public: "/v1/cluster/:uuid/bootstrap",
        });
    }

    async init () {
        await this.fplus.init();
        await this.clusters.init();
        await this.edge.init();
        await this.api.init();
        return this;
    }

    run () {
        this.api.run();
        this.clusters.run();
        this.steps.run();
        this.release.run();
    }
}
