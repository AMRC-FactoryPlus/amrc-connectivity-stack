/*
 * Copyright (c) University of Sheffield AMRC 2026.
 *
 * The Datasets pages take their calendar time zone from Data Access,
 * else the browser's. The tests were written for UK days, so they run
 * in Europe/London wherever the machine is. Tests of other zones set
 * their own and put this one back.
 */

import { set_calendar_zone } from '../src/lib/datasets/model.js'

set_calendar_zone('Europe/London')
