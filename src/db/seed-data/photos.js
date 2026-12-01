// The photos SR&C gave the team, as imported by `npm run photos:import`.
//
// slug:     the name the import script gave the file (from its file name)
// label:    a short name staff see in the admin site
// alt:      alt text describing what the photo shows (written by looking at each photo)
// entry:    the demo field entry the photo is attached to, which decides the
//           project it appears with. No entry = a staff photo with no project.
// adults / children: whether the photo shows adults or children, so the seed
//           can add the matching consent records (see seedRealPhotos in seed.js)
// named:    people named in the photo. Only the founders are named.

module.exports = [
  // --- Education
  { slug: 'education-2', label: 'Students outside school', entry: 'fees-served-3', adults: true, children: true, alt: 'A large group of primary students in green and blue uniforms outside their school with teachers and visitors.' },
  { slug: 'education-1', label: 'Open-sided classroom', entry: 'mentoring-served-3', adults: true, children: true, alt: 'Students in green uniforms sit at long tables in an open-sided classroom while a visitor leans in to talk with them.' },
  { slug: '6bf1319f1b35ef26910892b068e6ba71', label: 'Three children on a hammock', entry: 'story-fees', children: true, alt: 'Three children sit close together on a hammock under banana trees, smiling.' },
  { slug: 'img-3438', label: 'Plank walkway', entry: 'mentoring-served-2', children: true, alt: 'A girl carries a small child on her shoulders along a narrow plank walkway through tall grass.' },
  { slug: 'att-hglhd1x2jdiqiz87ttlmckltbfpzacwyhevqgyen0sw', label: 'Boys on a pebble beach', entry: 'mentoring-visit-0', children: true, alt: 'Two boys stand on a pebble beach; one holds a tall bundle of cut cane.' },
  { slug: 'att-ilcc8ggghauhexwsbv8y3xzz2ked4h8kk4pjc6gyrc0', label: 'Children in a frangipani tree', entry: 'mentoring-visit-1', children: true, alt: 'Three children climb a frangipani tree beside a road.' },

  // --- Water tanks
  { slug: 'water-tank-1', label: 'Tank crew', entry: 'tanks-served-3', adults: true, alt: 'A work crew in orange and yellow shirts stands with a visitor in front of a newly installed water tank.' },
  { slug: 'water-tank-2', label: 'Blue tank and sink', entry: 'tanks-visit-1', adults: true, children: true, alt: 'Children and two women stand beside a blue water tank and a new concrete sink outside a house.' },
  { slug: 'water-tank-3', label: 'Two women at a tank', entry: 'story-tanks', adults: true, alt: 'Two women stand in front of a new water tank, with a concrete washing sink beside it.' },
  { slug: 'eac954c5-e11e-4f32-b4c2-547028389d7f', label: 'Three people at a donated tank', entry: 'tanks-served-2', adults: true, alt: 'A man and two women stand smiling beside a new water tank marked as donated by The Church of Jesus Christ of Latter-day Saints.' },
  { slug: 'img-8950', label: 'Tank on a block stand', entry: 'tanks-visit-0', alt: 'A new cream-colored water tank on a concrete block stand beside a house.' },
  { slug: 'img-8955', label: 'Four men at a tank', entry: 'tanks-served-1', adults: true, alt: 'Four men stand beside a water tank installed on a concrete block stand.' },
  { slug: 'img-8956', label: 'Four men at a tank (second shot)', entry: 'tanks-served-1', adults: true, alt: 'Four men stand beside a water tank installed on a concrete block stand, seen from slightly farther back.' },
  { slug: 'c4c7a92c-47db-4c67-891e-4f5f0e1718a2', label: 'Carrying a tank uphill', entry: 'tanks-served-0', adults: true, alt: 'A group of men carry a large water tank up a steep hillside path to a home.' },
  { slug: 'corey-and-janis-1', label: 'Founders with families at a tank', entry: 'founders-visit-tanks', named: ['Corey Lindley', 'Janis Lindley'], adults: true, children: true, alt: 'Corey and Janis Lindley stand with a large group of children and parents in front of a new water tank.' },

  // --- WASH stations, sinks and bathrooms
  { slug: 'wash-station', label: 'WASH station', entry: 'wash-served-3', adults: true, alt: 'Three people stand at a new concrete wash station with a tap, in front of a large blue water tank.' },
  { slug: 'completed-sink', label: 'Completed sink', entry: 'wash-visit-1', children: true, alt: 'A newly built concrete washing sink beside a house, with a small child standing next to it.' },
  { slug: 'new-bathroom', label: 'New bathroom', entry: 'wash-visit-0', alt: 'Inside a newly built bathroom with a toilet, a floor drain and a louvered window.' },
  { slug: 'att-dqdi3pe-p8w6gxqpfwomdewxqvswqioadd2itks-wrw', label: 'Washing with buckets', entry: 'wash-served-0', adults: true, alt: 'A woman stands in her yard beside the buckets and basins she uses for washing.' },
  { slug: 'att-arrakrfo3xe0sl-c6ss050ava3h2xmz7zlnouarcajo', label: 'Girls filling buckets', entry: 'wash-served-1', children: true, alt: 'Two girls smile while filling buckets with water under a raised wooden house.' },

  // --- Home repair and construction
  { slug: 'home-repair-after', label: 'Home repair: after', entry: 'homes-served-3', alt: 'A finished small raised house with bright blue walls, a veranda and a new roof.' },
  { slug: 'home-repair-before', label: 'Home repair: before', entry: 'homes-visit-0', alt: 'A leaning shelter made of rusted, buckled corrugated iron sheets, before repair.' },
  { slug: 'att-o73ogpbnkwalml7cxyirgrehmrw4ha92c1igotfdaq8', label: 'Standing in the new frame', entry: 'story-homes', adults: true, alt: 'A woman stands inside the open timber frame of a house being built.' },

  // --- Humanitarian aid and village life
  { slug: 'att-ljwb4zstzg9itphhuqe4dti8oryu1wrvufcnx-loty8', label: 'Woman on her veranda', entry: 'relief-served-3', adults: true, alt: 'An older woman sits on the wooden veranda of her house while two dogs sleep nearby.' },
  { slug: 'img-3522', label: 'Mother and baby', entry: 'relief-visit-1', adults: true, children: true, alt: 'A young woman holds a sleeping baby in a grassy yard with laundry drying behind her.' },
  { slug: 'ec204be1-a513-4e1d-b9ca-c657bdbd2599', label: 'Village group', entry: 'relief-served-2', adults: true, children: true, alt: 'Children and adults from a village stand on a path in front of a thatched-roof house.' },
  { slug: 'att-pe-tiqef6psyzoujxaol-ymmewfh148h8-y6xz4rabi', label: 'Children with a boat', entry: 'relief-served-1', children: true, alt: 'Children crouch beside and sit in a small boat pulled up on a pebble beach.' },
  { slug: 'att-tuupgdy-z2uhwc-nnbtbdedvcg1vcle3au0n2zdarxk', label: 'Children on the beach', entry: 'relief-served-0', children: true, alt: 'Young children sit and play on a dark sand beach in the late afternoon.' },
  { slug: 'corey-and-janis-2', label: 'Founders with a coastal village', entry: 'founders-visit-relief', named: ['Corey Lindley', 'Janis Lindley'], adults: true, children: true, alt: 'Corey and Janis Lindley with families and children from a coastal village, gathered under a large tree on the beach.' },
  { slug: 'att-uijvnuxlef1zl5r02hquhisaymgtzj9rlzjy2uyjnfm', label: 'Coastal village', entry: 'relief-visit-0', alt: 'Houses and a wooden jetty at the water’s edge of a coastal village, backed by palm trees.' },

  // --- Small business classes and businesses
  { slug: 'small-business-classes', label: 'Small business class', entry: 'classes-served-3', adults: true, alt: 'Women sit around tables in a wood-paneled room during a small business class.' },
  { slug: 'att-wlojms-eqr1xuaz-jufjbex9vqphbpklcabpa8gpaac', label: 'Woman beside red flowers', entry: 'classes-visit-1', adults: true, alt: 'A woman smiles beside a bush of red flowers on a gravel path.' },
  { slug: 'img-8953', label: 'Building crew', entry: 'crew-metrics-4', adults: true, alt: 'A building crew in high-visibility shirts gathers in front of a newly built washroom and water tank.' },
  { slug: 'img-8957', label: 'Pouring concrete on a hillside', entry: 'crew-metrics-3', adults: true, alt: 'Workers mix and pour concrete on a hillside for a drainage channel.' },
  { slug: 'img-8962', label: 'Shoveling concrete', entry: 'crew-metrics-2', adults: true, alt: 'Volunteers and local workers shovel wet concrete at a building site.' },
  { slug: 'img-8968', label: 'Laying blocks', entry: 'blocks-metrics-4', adults: true, alt: 'Workers lay concrete blocks in a trench beside a house.' },
  { slug: 'home-construction', label: 'Timber house frame', entry: 'carpentry-metrics-4', adults: true, alt: 'The timber frame of a new raised house under construction, with a worker standing beside it.' },

  // --- Staff photos (no project)
  { slug: 'office-team', label: 'Office team', alt: 'The SR&C office team, about fifteen people, together in the office.' },
  { slug: 'field-officers', label: 'Field officers', alt: 'Two SR&C field officers in blue polo shirts stand smiling on a veranda.' },
  { slug: 'img-8931', label: 'Three men in an office', alt: 'Three men take a photo together in an office.' },
  { slug: 'img-8999', label: 'Two men outside an office', alt: 'Two men in shirts and ties stand together outside an office building.' },
];
