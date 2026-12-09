import MySQLdb as msq  # Note: For Python 3, install 'mysqlclient' package
from geopy import geocoders
from collections import OrderedDict
import json
from firebase import firebase
import datetime
import random
from time import strftime
import sys
import os

# Database configuration from environment variables
DB_HOST = os.environ.get('WHATUPSF_DB_HOST', 'mysql.whatupsf.com')
DB_USER = os.environ.get('WHATUPSF_DB_USER', 'kramamurthi')
DB_PASSWORD = os.environ.get('WHATUPSF_DB_PASSWORD')
DB_NAME = os.environ.get('WHATUPSF_DB_NAME', 'sfev')

if not DB_PASSWORD:
    raise ValueError("WHATUPSF_DB_PASSWORD environment variable must be set")

#works
def get_db_connection(dbName=None):
    """Create and return a database connection"""
    db_name = dbName or DB_NAME
    return msq.connect(DB_HOST, DB_USER, DB_PASSWORD, db_name)

#works
def getListOfAddresses(dbName, tblName):

    db = get_db_connection(dbName)
    cursor = db.cursor()
    sql = "SELECT address, city, state, zipcode FROM %s" %(tblName)
    print(sql)
    try:
        cursor.execute(sql)
        rows = cursor.fetchall()
        addressList = []
        for row in rows:
            address = row[0]
            city = row[1]
            state = row[2]
            zipcode = row[3]
            streetAddress = address + ', ' + city + ', ' + state + ' ' + repr(zipcode)
            addressList.append(streetAddress)

    except:
        print("Error: unable to execute query")
    else:
        return addressList
    finally:
        db.close()

def setLatLng(dbName, tblName):

    addressList = getListOfAddresses(dbName, tblName)
    googleEncoder = geocoders.GoogleV3()
    for address in addressList:
        place, (lat, lng) = googleEncoder.geocode(address)
        print("%s: %.5f, %.5f" % (place, lat, lng))

def get_karaoke_songs(cursor):
    """Active songs from the karaoke table as (artist, title, media_url, bpm) tuples.

    Kept apart from the main query on purpose: if the table is missing or the query fails,
    karaoke nights simply stay silent instead of get_latest_info returning None and
    publish.json being written as null.
    """
    try:
        cursor.execute("SELECT artist, title, media_url, bpm FROM karaoke "
                       "WHERE active = 1 AND media_url <> ''")
        return list(cursor.fetchall())
    except Exception as e:
        print("Warning: karaoke songs unavailable, karaoke nights stay silent:", e)
        return []


def get_latest_info(dbName):

    db = get_db_connection(dbName)
    cursor = db.cursor()
    karaoke_songs = get_karaoke_songs(cursor)
    # Dealt like cards: shuffled once, one per karaoke night, so no two venues share a song
    # until every song has been used. Only then is a fresh shuffle dealt.
    karaoke_deck = []
    # Outside Lands stages are excluded: they only ever have events during the festival,
    # so citywide they would sit in Golden Gate Park as permanently dead markers. The rows
    # and their coordinates stay in the DB for osl_ingest.py to reuse next August.
    sql = """SELECT V.name, V.latitude, V.longitude, V.url,
                    E.event_price, E.event_date, E.event_time,
                    B.name, B.media_url, B.bpm
                    FROM venues V
                    LEFT JOIN events E ON V.id = E.venue_id AND E.event_date = CURDATE()
                    LEFT JOIN bands B ON B.id = E.band_id
                    WHERE V.url NOT LIKE '%sfoutsidelands%'
                    ORDER BY V.name, E.event_time
          """
    try:
        cursor.execute(sql)
        rows = cursor.fetchall()

        # Group events by venue (ORDER BY V.name stable within SQL result)
        venue_map = {}
        for row in rows:
            venue_name = row[0]
            if venue_name not in venue_map:
                venue_map[venue_name] = {
                    'venue': venue_name,
                    'lat': row[1],
                    'lng': row[2],
                    'url': row[3],
                    'events': []
                }

            if row[7]:  # band name — real event row
                fmt = '%I:%M %p'
                event_time = (datetime.datetime.min + row[6]).time() if row[6] else None
                event = {
                    'eventName': row[7],
                    'eventTime': event_time.strftime(fmt) if event_time else '',
                    'eventPrice': str(row[4]) + '$' if row[4] else '',
                    'eventUrl': row[8] or '',
                    'eventBpm': row[9],
                }
                # A karaoke night has no music of its own (the scraper leaves non-music acts
                # unenriched), so give it a random song from the karaoke table. A media_url set
                # on the band by hand still wins.
                if karaoke_songs and not event['eventUrl'] and 'karaoke' in row[7].lower():
                    if not karaoke_deck:
                        karaoke_deck = random.sample(karaoke_songs, len(karaoke_songs))
                    dealt = karaoke_deck.pop()
                    artist, title, media_url, bpm = dealt
                    event['eventUrl'] = media_url
                    event['eventBpm'] = bpm
                    event['eventSong'] = f'{artist} - {title}'
                    # The whole songbook for the karaoke reel to swipe through: the dealt song
                    # first, the rest in a shuffled order of their own.
                    rest = [s for s in karaoke_songs if s is not dealt]
                    event['eventKaraoke'] = [
                        {'url': s[2], 'artist': s[0], 'title': s[1], 'bpm': s[3]}
                        for s in [dealt] + random.sample(rest, len(rest))
                    ]
                venue_map[venue_name]['events'].append(event)

        return list(venue_map.values())

    except:
        print("Error: unable to execute query or process it: ", sys.exc_info()[0])
    finally:
        db.close()


def get_json_data(dbName, tblName):

    db = get_db_connection(dbName)
    cursor = db.cursor()
    sql = "SELECT name, latitude, longitude, url FROM %s" %(tblName)
    try:
        cursor.execute(sql)
        rows = cursor.fetchall()
        jsonList = []
        for row in rows:
            venue = row[0]
            lat = row[1]
            lng = row[2]
            url = row[3]
            curDict = {'venue': venue,
                       'lat': lat,
                       'lng': lng,
                       'url': url,
                       'events': [{'eventName': '',
                                   'eventTime': '',
                                   'eventPrice': '',
                                   'eventUrl': ''
                                   }]
                       }
            jsonList.append(curDict)

    except:
        print("Error: unable to execute query")
    else:
        return jsonList
    finally:
        db.close()


def dictfetchall(cursor):
    "Returns all rows from a cursor as a dict"
    desc = cursor.description
    return [OrderedDict(zip([col[0] for col in desc], row)) for row in cursor.fetchall()]

#TODO works
def get_table_json(dbName, tblName):

    db = get_db_connection(dbName)
    cursor = db.cursor()
    sql = "SELECT * from %s" %(tblName)
    try:
        cursor.execute(sql)
        jsonList = dictfetchall(cursor)
    except:
        print("Error: unable to execute query")
    else:
        return jsonList
    finally:
        db.close()

                                            
def dump_table_json(dbName, tblName):

    jData = get_table_json(dbName, tblName)
    jString = json.dumps(jData, sort_keys = False, indent=4)
    fH = open(tblName + ".json","w")
    fH.write(jString)
    fH.close()


def dump_latest_info(dbName):

    jData = get_latest_info(dbName)
    jString = json.dumps(jData, sort_keys = False, indent=4)
    fH = open("publish.json", "w")
    fH.write(jString)
    fH.close()

#TODO broken
def get_events(dump=False):

    eventList = []
    fire = firebase.FirebaseApplication('https://popping-fire-3129.firebaseio.com/')
    jData  = fire.get('', None)
    if dump:
        jString = json.dumps(jData, sort_keys = False, indent=4)
        fH = open("events.json","w")
        fH.write(jString)
        fH.close()
    for venue in jData:
        for event in venue[u'events']:
            if event[u'eventName'] != u'':
                eventList.append(event)

    return eventList, jData

#TODO broken
def updated_venues(dump=False):
    E,D = get_events()
    V = get_json_data('sfev', 'venues')
    for venue in V:
        exists = False
        for location in D:
            if location['venue'] == venue['venue']:
                exists = True
        if not exists:
            D.append(venue)

    if dump:
        jString = json.dumps(D, sort_keys = False, indent=4)        
        fH = open("new_events.json","w")
        fH.write(jString)
        fH.close()

    return D


def ingest_bands(dbName, tblName):
    db = get_db_connection(dbName)
    cursor = db.cursor()
    events_data = get_events()  #Today's existing events

    # Get Unique Existing Bands in Table
    sql = "SELECT * from %s" %(tblName)
    print("Query: " + sql)
    try:
        cursor.execute(sql)
        rows = cursor.fetchall()
        bandList = []
        for row in rows:
            bandList.append(row[1])
    except:
        print("Error: unable to execute read query")
    else:
        for event in events_data:
            if event['eventName'] not in bandList:
                sql = """INSERT into %s(name, media_url) VALUES("%s", "%s")""" %(tblName, event['eventName'], event['eventUrl'])
                print(sql)
                cursor.execute(sql)
    finally:
        db.close()
